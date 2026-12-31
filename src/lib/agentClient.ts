import type { Card } from './cardProtocol';

export interface ServerHealthResult {
  ok: boolean;
  model?: string;
  ollamaOk?: boolean;
  calendarConfigured?: boolean;
  ntfyConfigured?: boolean;
  error?: string;
}

export interface StreamAgentChatParams {
  url: string;
  token: string;
  threadId?: string;
  /** Names this reply, so it can be stopped. */
  runId?: string;
  text: string;
  images?: string[];
  signal?: AbortSignal;
  onSay: (delta: string) => void;
  onCard: (card: Card) => void;
  onChips: (chips: string[]) => void;
  /** True while the model is loading. */
  onWaking?: (waking: boolean) => void;
}

export interface StreamAgentChatResult {
  threadId?: string;
  status: 'done' | 'paused';
  approvalId?: string;
}

export interface RespondToApprovalParams {
  url: string;
  token: string;
  approvalId: string;
  approve: boolean;
  runId?: string;
  signal?: AbortSignal;
  onSay: (delta: string) => void;
  onCard: (card: Card) => void;
  onChips: (chips: string[]) => void;
  onWaking?: (waking: boolean) => void;
}

export interface ParsedSseEvent {
  event: string;
  data: unknown;
}

export function serverUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:8787';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function serverHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  const cleanToken = token.trim();
  if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;
  return headers;
}

export function parseSseBlock(block: string): ParsedSseEvent | null {
  const lines = block.split(/\r?\n/);
  let event = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      event = line.slice(6).trim() || 'message';
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');
  try {
    return { event, data: JSON.parse(rawData) };
  } catch {
    return { event, data: rawData };
  }
}

async function consumeAgentSse(
  res: Response,
  callbacks: {
    onSay: (delta: string) => void;
    onCard: (card: Card) => void;
    onChips: (chips: string[]) => void;
    onWaking?: (waking: boolean) => void;
  }
): Promise<StreamAgentChatResult> {
  if (!res.body) {
    throw new Error('Agent server returned an empty stream');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: StreamAgentChatResult = { status: 'done' };

  const handleEvent = (parsed: ParsedSseEvent | null) => {
    if (!parsed) return;
    const { event, data } = parsed;

    if (event === 'status') {
      callbacks.onWaking?.((data as { state?: unknown } | null)?.state === 'waking');
      return;
    }

    if (event === 'say') {
      if (typeof data === 'string') {
        callbacks.onSay(data);
      } else if (data && typeof data === 'object') {
        const record = data as { text?: unknown; delta?: unknown };
        const text =
          typeof record.text === 'string'
            ? record.text
            : typeof record.delta === 'string'
              ? record.delta
              : '';
        if (text) callbacks.onSay(text);
      }
      return;
    }

    if (event === 'card' && data && typeof data === 'object') {
      callbacks.onCard(data as Card);
      return;
    }

    if (event === 'chips') {
      if (Array.isArray(data)) {
        callbacks.onChips(data.filter((c): c is string => typeof c === 'string'));
      } else if (data && typeof data === 'object') {
        const record = data as { chips?: unknown };
        if (Array.isArray(record.chips)) {
          callbacks.onChips(record.chips.filter((c): c is string => typeof c === 'string'));
        }
      }
      return;
    }

    if (event === 'done' && data && typeof data === 'object') {
      const record = data as { threadId?: unknown; status?: unknown; approvalId?: unknown };
      result = {
        threadId: typeof record.threadId === 'string' ? record.threadId : result.threadId,
        status: record.status === 'paused' ? 'paused' : 'done',
        approvalId: typeof record.approvalId === 'string' ? record.approvalId : undefined,
      };
      return;
    }

    if (event === 'error') {
      const msg =
        typeof data === 'string'
          ? data
          : data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
            ? (data as { message: string }).message
            : 'Agent server stream error';
      throw new Error(msg);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      handleEvent(parseSseBlock(block));
    }
  }

  if (buffer.trim()) {
    handleEvent(parseSseBlock(buffer));
  }

  return result;
}

export async function checkServerHealth(
  url: string,
  token: string
): Promise<ServerHealthResult> {
  const base = serverUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Health check timed out')), 4000);

  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      mode: 'cors',
      headers: serverHeaders(token),
      signal: controller.signal,
    });

    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as {
      ok?: boolean;
      model?: string;
      ollamaOk?: boolean;
      ollama?: { ok?: boolean; reachable?: boolean };
      calendarConfigured?: boolean;
      ntfyConfigured?: boolean;
    };

    const ollamaOk =
      typeof data.ollamaOk === 'boolean'
        ? data.ollamaOk
        : typeof data.ollama?.ok === 'boolean'
          ? data.ollama.ok
          : typeof data.ollama?.reachable === 'boolean'
            ? data.ollama.reachable
            : undefined;

    return {
      ok: Boolean(data.ok ?? true),
      model: typeof data.model === 'string' ? data.model : undefined,
      ollamaOk,
      ...(typeof data.calendarConfigured === 'boolean'
        ? { calendarConfigured: data.calendarConfigured }
        : {}),
      ...(typeof data.ntfyConfigured === 'boolean'
        ? { ntfyConfigured: data.ntfyConfigured }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach agent server',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function streamAgentChat(
  params: StreamAgentChatParams
): Promise<StreamAgentChatResult> {
  const { url, token, threadId, runId, text, images, signal, onSay, onCard, onChips, onWaking } = params;
  const base = serverUrl(url);
  const res = await fetch(`${base}/chat`, {
    method: 'POST',
    mode: 'cors',
    headers: serverHeaders(token, true),
    body: JSON.stringify({
      ...(threadId ? { threadId } : {}),
      ...(runId ? { runId } : {}),
      text,
      ...(images && images.length > 0 ? { images } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Agent /chat failed with HTTP ${res.status}`);
  }

  return consumeAgentSse(res, { onSay, onCard, onChips, onWaking });
}

export async function respondToApproval(
  params: RespondToApprovalParams
): Promise<{ status: 'done' | 'paused'; approvalId?: string }> {
  const { url, token, approvalId, approve, runId, signal, onSay, onCard, onChips, onWaking } = params;
  const base = serverUrl(url);
  const res = await fetch(`${base}/approvals/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    mode: 'cors',
    headers: serverHeaders(token, true),
    body: JSON.stringify({ approve, ...(runId ? { runId } : {}) }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Approval request failed with HTTP ${res.status}`);
  }

  const result = await consumeAgentSse(res, { onSay, onCard, onChips, onWaking });
  return { status: result.status, approvalId: result.approvalId };
}

/** Asks the PC to load the model now, so it is ready when the message is sent. */
export async function warmServerModel(url: string, token: string): Promise<void> {
  await fetch(`${serverUrl(url)}/warm`, { method: 'POST', headers: serverHeaders(token) });
}

/** Ends a reply on the PC. Closing the connection alone would leave the PC working on it. */
export async function stopAgentRun(url: string, token: string, runId: string): Promise<void> {
  await fetch(`${serverUrl(url)}/chat/stop`, {
    method: 'POST',
    headers: serverHeaders(token, true),
    body: JSON.stringify({ runId }),
  });
}

export interface ServerModels {
  /** False while Ollama isn't answering, so some models may be missing. */
  ollamaUp?: boolean;
  /** Whether models can be added and removed from here. */
  canManage?: boolean;
  /** `automatic` is Mochi getting its own default model. */
  download?: { name: string; percent: number; automatic: boolean };
  /** How the last download ended. */
  notice?: { ok: boolean; message: string };
  model: string;
  /** True when server/.env decides, so there is nothing to pick. */
  fixed: boolean;
  models: Array<{ name: string; sizeBytes: number }>;
}

export async function fetchServerModels(url: string, token: string): Promise<ServerModels> {
  const res = await fetch(`${serverUrl(url)}/models`, { headers: serverHeaders(token) });
  if (!res.ok) throw new Error(`Could not read the models (HTTP ${res.status})`);
  return (await res.json()) as ServerModels;
}

export async function setServerModel(url: string, token: string, model: string): Promise<void> {
  const res = await fetch(`${serverUrl(url)}/model`, {
    method: 'POST',
    headers: serverHeaders(token, true),
    body: JSON.stringify({ model }),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `Could not switch the model (HTTP ${res.status})`);
}

export async function changeServerModels(url: string, token: string, action: 'add' | 'remove' | 'cancel', name = ''): Promise<void> {
  const res = await fetch(`${serverUrl(url)}/models/${action}`, {
    method: 'POST',
    headers: serverHeaders(token, true),
    body: JSON.stringify({ name }),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `Could not change the models (HTTP ${res.status})`);
}

export interface ServerThreadSummary {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface ServerThreadDetail extends ServerThreadSummary {
  messages: Array<{ role: string; content: string; created_at?: number; images?: string[] }>;
}

export async function fetchServerThreads(url: string, token: string): Promise<ServerThreadSummary[]> {
  const base = serverUrl(url);
  const res = await fetch(`${base}/threads`, {
    method: 'GET',
    mode: 'cors',
    headers: serverHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /threads failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as ServerThreadSummary[]) : [];
}

export async function fetchServerThread(
  url: string,
  token: string,
  threadId: string
): Promise<ServerThreadDetail> {
  const base = serverUrl(url);
  const res = await fetch(`${base}/threads/${encodeURIComponent(threadId)}`, {
    method: 'GET',
    mode: 'cors',
    headers: serverHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /threads/${threadId} failed (HTTP ${res.status})`);
  return (await res.json()) as ServerThreadDetail;
}

export async function deleteServerThread(
  url: string,
  token: string,
  threadId: string
): Promise<void> {
  const base = serverUrl(url);
  const res = await fetch(`${base}/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    mode: 'cors',
    headers: serverHeaders(token, false),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`DELETE /threads/${threadId} failed (HTTP ${res.status})`);
  }
}

export async function triggerServerKill(url: string, token: string): Promise<{ ok: boolean; killed: boolean }> {
  const base = serverUrl(url);
  const res = await fetch(`${base}/pc/kill`, {
    method: 'POST',
    mode: 'cors',
    headers: serverHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Kill switch failed (HTTP ${res.status})`);
  return (await res.json()) as { ok: boolean; killed: boolean };
}

export async function resetServerKill(url: string, token: string): Promise<{ ok: boolean; killed: boolean }> {
  const base = serverUrl(url);
  const res = await fetch(`${base}/pc/reset`, {
    method: 'POST',
    mode: 'cors',
    headers: serverHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Reset kill switch failed (HTTP ${res.status})`);
  return (await res.json()) as { ok: boolean; killed: boolean };
}

export async function speakLocalText(
  url: string,
  token: string,
  text: string
): Promise<{ ok: boolean }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true };
  const base = serverUrl(url);
  const res = await fetch(`${base}/pc/speak`, {
    method: 'POST',
    mode: 'cors',
    headers: serverHeaders(token, true),
    body: JSON.stringify({ text: trimmed }),
  });
  if (!res.ok) throw new Error(`Local TTS failed (HTTP ${res.status})`);
  return (await res.json().catch(() => ({ ok: true }))) as { ok: boolean };
}
