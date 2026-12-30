import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { StoredMessage } from './db.ts';
import { isCalendarConfigured } from './calendar.ts';
import { isGmailConfigured } from './gmail.ts';
import { OLLAMA_TOOLS } from './tools.ts';

const CALENDAR_TOOL_NAMES = new Set([
  'list_upcoming_events',
  'find_free_slots',
  'reschedule_event',
  'create_event',
  'delete_event',
]);

const GMAIL_TOOL_NAMES = new Set(['list_emails', 'read_email']);

export interface ChatRequest {
  messages: StoredMessage[];
  tools: boolean;
  onToken?: (delta: string) => void;
  /** Aborts the generation, used by the kill switch. */
  signal?: AbortSignal;
  /** Called when the model has to load before it can read this. */
  onWaking?: () => void;
  onStats?: (stats: ChatStats) => void;
  /** Room for a longer answer, for a model that spent the usual amount thinking. */
  roomy?: boolean;
}

/** What one model call cost. Holds no message text. */
export interface ChatStats {
  loadMs?: number;
  /** Prompt tokens the model had to read. Ollama doesn't always say how many it reused. */
  tokensRead?: number;
  tokensReused?: number;
}

const CHAT_TIMEOUT_MS = Number(process.env.MOCHI_CHAT_TIMEOUT_MS) || 90_000;
const chatSignal = (signal?: AbortSignal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(CHAT_TIMEOUT_MS)]) : AbortSignal.timeout(CHAT_TIMEOUT_MS);

export type ChatFn = (req: ChatRequest) => Promise<StoredMessage>;

export function isOpenAiCompatUrl(url: string): boolean {
  return /\/v1\/?$/i.test(url.trim());
}

export interface ModelStatus {
  reachable: boolean;
  modelInstalled: boolean;
  error?: string;
}

export function toOpenAiMessages(messages: StoredMessage[]): Array<Record<string, unknown>> {
  // Stored messages have no call ids, so number the calls and hand the ids to the tool results in order.
  let calls = 0;
  let unanswered: string[] = [];
  return messages.map((m) => {
    const out: Record<string, unknown> = {
      role: m.role,
      content: m.content ?? '',
    };
    if (m.tool_calls?.length) {
      const ids = m.tool_calls.map(() => `call_${calls++}`);
      unanswered = [...ids];
      out.tool_calls = m.tool_calls.map((tc, idx) => ({
        id: ids[idx],
        type: 'function',
        function: {
          name: tc.function.name,
          arguments:
            typeof tc.function.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function.arguments ?? {}),
        },
      }));
    }
    if (m.role === 'tool') out.tool_call_id = unanswered.shift() ?? `call_${calls++}`;
    return out;
  });
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      // ignore malformed JSON arguments
    }
  }
  return {};
}

export interface OpenAiOptions {
  /** Name used in error messages. */
  label: string;
  apiKey?: string;
  /** Replaces the default sampling settings. */
  params?: Record<string, unknown>;
  onStats?: (stats: ChatStats) => void;
}

export async function openAiChat(
  baseUrl: string,
  model: string,
  messages: StoredMessage[],
  activeTools: typeof OLLAMA_TOOLS | undefined,
  onToken?: (delta: string) => void,
  signal?: AbortSignal,
  { label, apiKey, params, onStats }: OpenAiOptions = { label: 'The model server' },
): Promise<StoredMessage> {
  const base = baseUrl.replace(/\/+$/, '');
  const useStream = Boolean(onToken);
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      signal: chatSignal(signal),
      body: JSON.stringify({
        model,
        messages: toOpenAiMessages(messages),
        stream: useStream,
        max_tokens: 1024,
        ...(params ?? { temperature: 0.45, reasoning_effort: 'none' }),
        ...(activeTools && activeTools.length > 0 ? { tools: activeTools } : {}),
      }),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(`${label} timed out after ${CHAT_TIMEOUT_MS / 1000}s.`);
    }
    throw err;
  }
  if (!res.ok) throw new Error(`${label} ${res.status}: ${(await res.text()).slice(0, 300)}`);

  if (!useStream || !res.body) {
    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error(`${label} returned no message`);
    const toolCalls = msg.tool_calls?.length
      ? msg.tool_calls.map((tc) => ({
          function: {
            name: tc.function?.name ?? '',
            arguments: parseToolArgs(tc.function?.arguments),
          },
        }))
      : undefined;
    return {
      role: 'assistant',
      content: msg.content ?? '',
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let suppressStream = false;
  const toolAccum = new Map<number, { name: string; args: string }>();

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const chunk = JSON.parse(payload) as {
          choices?: Array<{
            delta?: {
              content?: string | null;
              tool_calls?: Array<{
                index?: number;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          /** Sent by llama.cpp with the last chunk. */
          timings?: { prompt_n?: number; cache_n?: number };
        };
        if (chunk.timings) onStats?.({ tokensRead: chunk.timings.prompt_n, tokensReused: chunk.timings.cache_n });
        const deltaObj = chunk.choices?.[0]?.delta;
        if (deltaObj?.tool_calls?.length) {
          for (const tc of deltaObj.tool_calls) {
            const idx = tc.index ?? 0;
            const prev = toolAccum.get(idx) ?? { name: '', args: '' };
            toolAccum.set(idx, {
              name: prev.name + (tc.function?.name ?? ''),
              args: prev.args + (tc.function?.arguments ?? ''),
            });
          }
        }
        const delta = deltaObj?.content ?? '';
        if (delta) {
          content += delta;
          if (!suppressStream && content.trimStart().startsWith('{')) {
            suppressStream = true;
          }
          if (!suppressStream) {
            onToken?.(delta);
          }
        }
      } catch {
        // ignore partial SSE line
      }
    }
  }

  const toolCalls =
    toolAccum.size > 0
      ? Array.from(toolAccum.entries())
          .sort(([a], [b]) => a - b)
          .map(([, tc]) => ({
            function: { name: tc.name, arguments: parseToolArgs(tc.args) },
          }))
      : undefined;

  return { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) };
}

/** The tools worth offering: Google ones only once an account is connected. */
export function selectTools(tools: boolean): typeof OLLAMA_TOOLS | undefined {
  if (!tools) return undefined;
  const calOk = isCalendarConfigured();
  const gmailOk = isGmailConfigured();
  return OLLAMA_TOOLS.filter(
    (t) =>
      (calOk || !CALENDAR_TOOL_NAMES.has(t.function.name)) && (gmailOk || !GMAIL_TOOL_NAMES.has(t.function.name)),
  );
}

const KEEP_ALIVE = '30m';
/** Has to match between warming and chatting, or Ollama loads the model again. */
const NUM_CTX = 8192;

/** Whether Ollama has the model in memory, or null when it doesn't answer. */
export async function isLoaded(ollamaUrl: string, model: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(500) });
    const { models = [] } = (await res.json()) as { models?: Array<{ name: string }> };
    return models.some((m) => m.name === (model.includes(':') ? model : `${model}:latest`));
  } catch {
    return null;
  }
}

/** Loads the model before it is needed. */
export async function warmOllama(ollamaUrl: string, model: string): Promise<void> {
  if (isOpenAiCompatUrl(ollamaUrl)) return;
  await fetch(`${ollamaUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: KEEP_ALIVE, options: { num_ctx: NUM_CTX } }),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  }).catch(() => {});
}

/** A problem with the model, worded for the person. */
export class ModelError extends Error {
  constructor(
    message: string,
    /** Nothing was wrong with the question, so asking again can work. */
    readonly retry = false,
    /** Ollama itself isn't running. */
    readonly down = false,
  ) {
    super(message);
  }
}

const OLLAMA_DOWN = "Ollama, the app that runs Mochi's AI model, isn't answering. Open Ollama and try again.";
const MODEL_STOPPED = "Mochi's AI model stopped unexpectedly. Try again, and if it keeps happening, restart Ollama or choose a smaller model in Settings.";
const START_WAIT_MS = 20_000;

/** Starts Ollama on this PC and waits until it answers. False when it can't. */
export async function startOllama(ollamaUrl: string): Promise<boolean> {
  if (process.platform !== 'win32' || !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(ollamaUrl)) return false;
  const app = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama app.exe');
  const [exe, args] = existsSync(app) ? [app, []] : ['ollama', ['serve']];
  let missing = false;
  const child = spawn(exe, args, { windowsHide: true, stdio: 'ignore', detached: true });
  child.on('error', () => (missing = true));
  child.unref();
  for (const until = Date.now() + START_WAIT_MS; Date.now() < until && !missing; ) {
    const up = await fetch(`${ollamaUrl}/api/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
    if (up) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/** Ends a request when nothing has arrived for a while. A long answer that keeps coming is fine. */
function stallTimer() {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
  };
  alive();
  return { signal: controller.signal, alive, end: () => clearTimeout(timer) };
}

/** Ollama's own error text, turned into something the person can act on. */
function ollamaProblem(status: number, body: string, model: string): ModelError {
  if (status === 404 || /not found/i.test(body)) {
    return new ModelError(`The model "${model}" isn't installed. Choose another in Settings → Model, or run: ollama pull ${model}`);
  }
  if (/memory|vram/i.test(body)) {
    return new ModelError(`There isn't enough free memory for "${model}". Close a game or other heavy app, or choose a smaller model in Settings.`);
  }
  if (status >= 500) return new ModelError(MODEL_STOPPED, true);
  return new ModelError(`Ollama couldn't answer (${status}): ${body.slice(0, 200)}`);
}

export function ollamaChat(
  ollamaUrl: string,
  currentModel: string | (() => string),
  start: (url: string) => Promise<boolean> = startOllama,
): ChatFn {
  const ask = async ({ messages, tools, onToken, signal, onWaking, onStats, roomy }: ChatRequest, model: string): Promise<StoredMessage> => {
    const activeTools = selectTools(tools);
    if (onWaking) void isLoaded(ollamaUrl, model).then((loaded) => loaded === false && onWaking());

    const useStream = Boolean(onToken);
    const stall = stallTimer();
    let connected = false;
    try {
      const res = await fetch(`${ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, stall.signal]) : stall.signal,
        body: JSON.stringify({
          model,
          messages,
          stream: useStream,
          think: false,
          keep_alive: KEEP_ALIVE,
          options: { num_ctx: NUM_CTX, num_predict: roomy ? 4096 : 1024, temperature: 0.45, repeat_penalty: 1.15 },
          ...(activeTools && activeTools.length > 0 ? { tools: activeTools } : {}),
        }),
      });
      connected = true;
      if (!res.ok) throw ollamaProblem(res.status, await res.text(), model);

      if (!useStream || !res.body) {
        const data = (await res.json()) as { message?: StoredMessage };
        if (!data.message) throw new ModelError(MODEL_STOPPED, true);
        return { ...data.message, content: data.message.content ?? '' };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let toolCalls: StoredMessage['tool_calls'] = undefined;
      let suppressStream = false;
      let finished = false;
      let thought = 0;
      let ending = '';

      const readLine = (line: string) => {
        if (!line.trim()) return;
        let chunk: { message?: StoredMessage & { thinking?: string }; error?: string; done?: boolean; done_reason?: string; load_duration?: number; prompt_eval_count?: number };
        try {
          chunk = JSON.parse(line);
        } catch {
          return; // A cut-off line. `finished` below catches an answer that never ended.
        }
        // After it has started answering, Ollama reports a crash here and not in the status.
        if (chunk.error) throw ollamaProblem(500, chunk.error, model);
        if (chunk.done) {
          finished = true;
          ending = `${chunk.done_reason ?? 'no reason'}, read ${chunk.prompt_eval_count ?? '?'} tokens`;
          onStats?.({ loadMs: Math.round((chunk.load_duration ?? 0) / 1e6), tokensRead: chunk.prompt_eval_count });
        }
        thought += chunk.message?.thinking?.length ?? 0;
        if (chunk.message?.tool_calls?.length) {
          toolCalls = [...(toolCalls ?? []), ...chunk.message.tool_calls];
        }
        const delta = chunk.message?.content ?? '';
        if (!delta) return;
        content += delta;
        if (!suppressStream && content.trimStart().startsWith('{')) suppressStream = true;
        if (!suppressStream) onToken?.(delta);
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        stall.alive();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) readLine(line);
      }
      readLine(buffer);
      if (!finished) throw new ModelError(MODEL_STOPPED, true);
      // Says why without saying what, because this ends up in a log file.
      if (!content.trim() && !toolCalls) console.warn(`Empty answer from ${model}: ${ending}, ${thought} characters of thinking.`);
      return { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) };
    } catch (err) {
      if (err instanceof ModelError || signal?.aborted) throw err;
      if (stall.signal.aborted) {
        throw new ModelError(`Mochi's AI model has been silent for ${Math.round(CHAT_TIMEOUT_MS / 1000)} seconds, so I stopped waiting. A smaller model in Settings answers faster.`);
      }
      throw connected ? new ModelError(MODEL_STOPPED, true) : new ModelError(OLLAMA_DOWN, true, true);
    } finally {
      stall.end();
    }
  };

  return async (req) => {
    const model = typeof currentModel === 'string' ? currentModel : currentModel();
    if (isOpenAiCompatUrl(ollamaUrl)) {
      return openAiChat(ollamaUrl, model, req.messages, selectTools(req.tools), req.onToken, req.signal, {
        label: 'The model server',
        onStats: req.onStats,
      });
    }
    let shown = false;
    const { onToken } = req;
    const first: ChatRequest = {
      ...req,
      ...(onToken
        ? {
            onToken: (delta: string) => {
              shown = true;
              onToken(delta);
            },
          }
        : {}),
    };
    try {
      return await ask(first, model);
    } catch (err) {
      // Once part of an answer is on screen, a second try would write it twice.
      if (!(err instanceof ModelError) || !err.retry || shown || req.signal?.aborted) throw err;
      if (err.down) {
        req.onWaking?.();
        if (!(await start(ollamaUrl))) throw err;
      }
      req.signal?.throwIfAborted();
      return ask(req, model);
    }
  };
}

export interface InstalledModel {
  name: string;
  sizeBytes: number;
}

/** What Ollama has installed, or nothing when it can't be reached. */
export async function listOllamaModels(ollamaUrl: string): Promise<InstalledModel[]> {
  const openAi = isOpenAiCompatUrl(ollamaUrl);
  try {
    const res = await fetch(openAi ? `${ollamaUrl.replace(/\/+$/, '')}/models` : `${ollamaUrl}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { models?: Array<{ name: string; size?: number }>; data?: Array<{ id: string }> };
    return openAi
      ? (body.data ?? []).map((m) => ({ name: m.id, sizeBytes: 0 }))
      : (body.models ?? []).map((m) => ({ name: m.name, sizeBytes: m.size ?? 0 }));
  } catch {
    return [];
  }
}

/** Frees the graphics memory a model holds, so the next one fits. */
export async function unloadModel(ollamaUrl: string, model: string): Promise<void> {
  if (isOpenAiCompatUrl(ollamaUrl)) return;
  await fetch(`${ollamaUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: 0 }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export async function ollamaStatus(
  ollamaUrl: string,
  model: string,
): Promise<ModelStatus> {
  if (isOpenAiCompatUrl(ollamaUrl)) {
    try {
      const base = ollamaUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { reachable: false, modelInstalled: false, error: `HTTP ${res.status}` };
      const { data = [] } = (await res.json()) as { data?: Array<{ id: string }> };
      return { reachable: true, modelInstalled: data.some((m) => m.id === model) };
    } catch (e) {
      return { reachable: false, modelInstalled: false, error: (e as Error).message };
    }
  }
  try {
    const res = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { reachable: false, modelInstalled: false, error: `HTTP ${res.status}` };
    const { models = [] } = (await res.json()) as { models?: Array<{ name: string }> };
    const want = model.includes(':') ? model : `${model}:latest`;
    return { reachable: true, modelInstalled: models.some((m) => m.name === want) };
  } catch (e) {
    return { reachable: false, modelInstalled: false, error: (e as Error).message };
  }
}
