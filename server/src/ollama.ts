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
}

export async function openAiChat(
  baseUrl: string,
  model: string,
  messages: StoredMessage[],
  activeTools: typeof OLLAMA_TOOLS | undefined,
  onToken?: (delta: string) => void,
  signal?: AbortSignal,
  { label, apiKey, params }: OpenAiOptions = { label: 'The model server' },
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
        };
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

export function ollamaChat(ollamaUrl: string, currentModel: string | (() => string)): ChatFn {
  return async ({ messages, tools, onToken, signal }) => {
    const model = typeof currentModel === 'string' ? currentModel : currentModel();
    const activeTools = selectTools(tools);

    if (isOpenAiCompatUrl(ollamaUrl)) {
      return openAiChat(ollamaUrl, model, messages, activeTools, onToken, signal);
    }

    const useStream = Boolean(onToken);
    let res: Response;
    try {
      res = await fetch(`${ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: chatSignal(signal),
        body: JSON.stringify({
          model,
          messages,
          stream: useStream,
          think: false,
          keep_alive: '30m',
          options: { num_ctx: 8192, num_predict: 1024, temperature: 0.45, repeat_penalty: 1.15 },
          ...(activeTools && activeTools.length > 0 ? { tools: activeTools } : {}),
        }),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new Error(`Ollama timed out after ${CHAT_TIMEOUT_MS / 1000}s.`);
      }
      throw err;
    }
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);

    if (!useStream || !res.body) {
      const data = (await res.json()) as { message?: StoredMessage };
      if (!data.message) throw new Error('Ollama returned no message');
      return { ...data.message, content: data.message.content ?? '' };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let toolCalls: StoredMessage['tool_calls'] = undefined;
    let suppressStream = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const chunk = JSON.parse(trimmed) as { message?: StoredMessage };
          if (chunk.message?.tool_calls?.length) {
            toolCalls = [...(toolCalls ?? []), ...chunk.message.tool_calls];
          }
          const delta = chunk.message?.content ?? '';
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
          // ignore partial NDJSON line
        }
      }
    }
    return { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) };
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
