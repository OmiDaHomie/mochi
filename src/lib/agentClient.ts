import type { Card } from './cardProtocol';

export interface ServerHealthResult {
  ok: boolean;
  model?: string;
  ollamaOk?: boolean;
  calendarConfigured?: boolean;
  ntfyConfigured?: boolean;
  error?: string;
}

export interface ProactiveFeedItem {
  id: string;
  kind: 'briefing' | 'nudge';
  title: string;
  say: string;
  cards: Card[];
  actionId?: string | null;
  status: 'active' | 'executed' | 'dismissed';
  createdAt: number;
}

export interface StreamAgentChatParams {
  url: string;
  token: string;
  threadId?: string;
  text: string;
  images?: string[];
  signal?: AbortSignal;
  onSay: (delta: string) => void;
  onCard: (card: Card) => void;
  onChips: (chips: string[]) => void;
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
  signal?: AbortSignal;
  onSay: (delta: string) => void;
  onCard: (card: Card) => void;
  onChips: (chips: string[]) => void;
}

export interface ServerTask {
  id: string;
  title: string;
  status: 'running' | 'paused' | 'done' | 'cancelled' | string;
  prompt?: string;
  steps?: Array<{ text: string; status: 'done' | 'running' | 'pending' }>;
  created_at?: number;
  updated_at?: number;
}

export interface ServerArtifact {
  id: string;
  title: string;
  content: string;
  kind?: string;
  created_at?: number;
}

export interface ParsedSseEvent {
  event: string;
  data: unknown;
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:8787';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function buildHeaders(token: string, json = false): Record<string, string> {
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
  const base = normalizeUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Health check timed out')), 4000);

  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      mode: 'cors',
      headers: buildHeaders(token),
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
  const { url, token, threadId, text, images, signal, onSay, onCard, onChips } = params;
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/chat`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({
      ...(threadId ? { threadId } : {}),
      text,
      ...(images && images.length > 0 ? { images } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Agent /chat failed with HTTP ${res.status}`);
  }

  return consumeAgentSse(res, { onSay, onCard, onChips });
}

export async function respondToApproval(
  params: RespondToApprovalParams
): Promise<{ status: 'done' | 'paused'; approvalId?: string }> {
  const { url, token, approvalId, approve, signal, onSay, onCard, onChips } = params;
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/approvals/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ approve }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Approval request failed with HTTP ${res.status}`);
  }

  const result = await consumeAgentSse(res, { onSay, onCard, onChips });
  return { status: result.status, approvalId: result.approvalId };
}

export async function fetchServerTasks(url: string, token: string): Promise<ServerTask[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/tasks`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token),
  });
  if (!res.ok) throw new Error(`Failed to fetch tasks (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as ServerTask[]) : [];
}

export async function createServerTask(
  url: string,
  token: string,
  title: string,
  prompt: string
): Promise<ServerTask> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/tasks`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ title, prompt }),
  });
  if (!res.ok) throw new Error(`Failed to create task (HTTP ${res.status})`);
  return (await res.json()) as ServerTask;
}

export async function fetchServerArtifacts(url: string, token: string): Promise<ServerArtifact[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/artifacts`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token),
  });
  if (!res.ok) throw new Error(`Failed to fetch artifacts (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as ServerArtifact[]) : [];
}

export async function saveServerArtifact(
  url: string,
  token: string,
  title: string,
  content: string,
  kind?: string
): Promise<ServerArtifact> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/artifacts`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ title, content, ...(kind ? { kind } : {}) }),
  });
  if (!res.ok) throw new Error(`Failed to save artifact (HTTP ${res.status})`);
  return (await res.json()) as ServerArtifact;
}

function normalizeProactiveItem(raw: unknown): ProactiveFeedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';
  if (!id) return null;

  let cards: Card[] = [];
  if (Array.isArray(record.cards)) {
    cards = record.cards as Card[];
  } else if (typeof record.cards_json === 'string' && record.cards_json.trim()) {
    try {
      const parsed = JSON.parse(record.cards_json);
      if (Array.isArray(parsed)) cards = parsed as Card[];
    } catch {
      cards = [];
    }
  }

  const rawActionId = record.actionId !== undefined ? record.actionId : record.action_id;
  const actionId = typeof rawActionId === 'string' ? rawActionId : null;

  const rawCreated = record.createdAt !== undefined ? record.createdAt : record.created_at;
  const createdAt = typeof rawCreated === 'number' ? rawCreated : Date.now();

  const status =
    record.status === 'executed' || record.status === 'dismissed' ? record.status : 'active';

  return {
    id,
    kind: record.kind === 'nudge' ? 'nudge' : 'briefing',
    title: typeof record.title === 'string' && record.title ? record.title : 'Proactive Update',
    say: typeof record.say === 'string' ? record.say : '',
    cards,
    actionId,
    status,
    createdAt,
  };
}

function extractProactiveList(data: unknown): ProactiveFeedItem[] {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)
      ? (data as { items: unknown[] }).items
      : data && typeof data === 'object' && Array.isArray((data as { feed?: unknown }).feed)
        ? (data as { feed: unknown[] }).feed
        : [];
  return list.map(normalizeProactiveItem).filter((item): item is ProactiveFeedItem => item !== null);
}

export async function fetchProactiveFeed(
  url: string,
  token: string
): Promise<ProactiveFeedItem[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/proactive/feed`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token),
  });
  if (!res.ok) throw new Error(`Failed to fetch proactive feed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  return extractProactiveList(data);
}

export async function triggerBriefing(
  url: string,
  token: string
): Promise<ProactiveFeedItem | null> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/proactive/briefing`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Failed to run morning briefing (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  if (data && typeof data === 'object' && 'item' in data) {
    return normalizeProactiveItem((data as { item: unknown }).item);
  }
  return normalizeProactiveItem(data);
}

export async function triggerConflictScan(
  url: string,
  token: string
): Promise<ProactiveFeedItem[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/proactive/scan`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Failed to scan calendar (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  const list = extractProactiveList(data);
  if (list.length > 0) return list;
  const single =
    data && typeof data === 'object' && 'item' in data
      ? normalizeProactiveItem((data as { item: unknown }).item)
      : normalizeProactiveItem(data);
  return single ? [single] : [];
}

export async function respondProactiveAction(
  url: string,
  token: string,
  actionId: string,
  execute: boolean
): Promise<{ ok: boolean; status?: string }> {
  const base = normalizeUrl(url);
  const actionPath = execute ? 'execute' : 'dismiss';
  const res = await fetch(`${base}/api/actions/${encodeURIComponent(actionId)}/${actionPath}`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Action ${actionPath} failed (HTTP ${res.status})`);
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: string };
  return {
    ok: data.ok ?? true,
    status: typeof data.status === 'string' ? data.status : execute ? 'executed' : 'dismissed',
  };
}

export interface ServerThreadSummary {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface ServerThreadDetail extends ServerThreadSummary {
  messages: Array<{ role: string; content: string; created_at?: number }>;
}

export async function fetchServerThreads(url: string, token: string): Promise<ServerThreadSummary[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/threads`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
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
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/threads/${encodeURIComponent(threadId)}`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /threads/${threadId} failed (HTTP ${res.status})`);
  return (await res.json()) as ServerThreadDetail;
}

export async function deleteServerThread(
  url: string,
  token: string,
  threadId: string
): Promise<void> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`DELETE /threads/${threadId} failed (HTTP ${res.status})`);
  }
}

export async function triggerServerKill(url: string, token: string): Promise<{ ok: boolean; killed: boolean }> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/pc/kill`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Kill switch failed (HTTP ${res.status})`);
  return (await res.json()) as { ok: boolean; killed: boolean };
}

export async function resetServerKill(url: string, token: string): Promise<{ ok: boolean; killed: boolean }> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/pc/reset`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`Reset kill switch failed (HTTP ${res.status})`);
  return (await res.json()) as { ok: boolean; killed: boolean };
}

export interface PcStatus {
  os: string;
  killSwitchActive: boolean;
  allowlist: string[];
  blockedApps: string[];
  trustedTools: string[];
  promptTokenEstimate: number;
  recentActions: string[];
}

export interface PcSafetyPatch {
  trustedTools?: string[];
  allowlist?: string[];
}

export async function speakLocalText(
  url: string,
  token: string,
  text: string
): Promise<{ ok: boolean }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true };
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/pc/speak`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ text: trimmed }),
  });
  if (!res.ok) throw new Error(`Local TTS failed (HTTP ${res.status})`);
  return (await res.json().catch(() => ({ ok: true }))) as { ok: boolean };
}

export async function fetchPcStatus(url: string, token: string): Promise<PcStatus> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/pc/status`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /pc/status failed (HTTP ${res.status})`);
  return (await res.json()) as PcStatus;
}

export async function updatePcSafety(
  url: string,
  token: string,
  patch: PcSafetyPatch
): Promise<PcStatus> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/pc/safety`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`POST /pc/safety failed (HTTP ${res.status})`);
  return (await res.json()) as PcStatus;
}

export type ReminderRepeat = 'none' | 'daily' | 'weekly';

export interface ServerReminder {
  id: string;
  title: string;
  triggerAt: number;
  repeat: ReminderRepeat;
  status: 'pending' | 'done';
  createdAt: number;
}

export interface GoalStep {
  text: string;
  done: boolean;
}

export interface ServerGoal {
  id: string;
  title: string;
  status: 'active' | 'done';
  steps: GoalStep[];
  createdAt: number;
  updatedAt: number;
}

export interface ActivityEntry {
  id: string;
  tool: string;
  path?: string;
  status: string;
  durationMs?: number;
  timestamp: number;
}

function normalizeReminder(raw: unknown): ServerReminder | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const title = typeof r.title === 'string' ? r.title : '';
  if (!id || !title) return null;
  const triggerAt =
    typeof r.triggerAt === 'number'
      ? r.triggerAt
      : typeof r.trigger_at === 'number'
        ? r.trigger_at
        : Date.now();
  const repeat: ReminderRepeat =
    r.repeat === 'daily' || r.repeat === 'weekly' ? r.repeat : 'none';
  const status = r.status === 'done' ? 'done' : 'pending';
  const createdAt =
    typeof r.createdAt === 'number'
      ? r.createdAt
      : typeof r.created_at === 'number'
        ? r.created_at
        : Date.now();
  return { id, title, triggerAt, repeat, status, createdAt };
}

function normalizeGoal(raw: unknown): ServerGoal | null {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw as Record<string, unknown>;
  const id = typeof g.id === 'string' ? g.id : '';
  const title = typeof g.title === 'string' ? g.title : '';
  if (!id || !title) return null;
  let rawSteps: unknown[] = [];
  if (Array.isArray(g.steps)) {
    rawSteps = g.steps;
  } else if (typeof g.steps_json === 'string' && g.steps_json.trim()) {
    try {
      const parsed = JSON.parse(g.steps_json);
      if (Array.isArray(parsed)) rawSteps = parsed;
    } catch {
      rawSteps = [];
    }
  }
  const steps: GoalStep[] = rawSteps
    .map((s) => {
      if (typeof s === 'string') return { text: s, done: false };
      if (s && typeof s === 'object') {
        const rec = s as Record<string, unknown>;
        const text = typeof rec.text === 'string' ? rec.text : '';
        if (!text) return null;
        return { text, done: Boolean(rec.done) };
      }
      return null;
    })
    .filter((s): s is GoalStep => s !== null);

  const status = g.status === 'done' ? 'done' : 'active';
  const createdAt =
    typeof g.createdAt === 'number'
      ? g.createdAt
      : typeof g.created_at === 'number'
        ? g.created_at
        : Date.now();
  const updatedAt =
    typeof g.updatedAt === 'number'
      ? g.updatedAt
      : typeof g.updated_at === 'number'
        ? g.updated_at
        : createdAt;
  return { id, title, status, steps, createdAt, updatedAt };
}

function normalizeActivity(raw: unknown, idx: number): ActivityEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const tool =
    typeof a.tool === 'string'
      ? a.tool
      : typeof a.action === 'string'
        ? a.action
        : typeof a.kind === 'string'
          ? a.kind
          : 'action';
  const path =
    typeof a.path === 'string'
      ? a.path
      : typeof a.target === 'string'
        ? a.target
        : typeof a.detail === 'string'
          ? a.detail
          : undefined;
  const status =
    typeof a.status === 'string'
      ? a.status
      : typeof a.decision === 'string'
        ? a.decision
        : a.ok === false
          ? 'denied'
          : 'ok';
  const durationMs =
    typeof a.durationMs === 'number'
      ? a.durationMs
      : typeof a.duration_ms === 'number'
        ? a.duration_ms
        : typeof a.ms === 'number'
          ? a.ms
          : undefined;
  const timestamp =
    typeof a.timestamp === 'number'
      ? a.timestamp
      : typeof a.ts === 'number'
        ? a.ts
        : typeof a.created_at === 'number'
          ? a.created_at
          : typeof a.time === 'string'
            ? Date.parse(a.time) || Date.now()
            : Date.now();
  const id = typeof a.id === 'string' ? a.id : `act-${timestamp}-${idx}`;
  return { id, tool, path, status, durationMs, timestamp };
}

export async function fetchReminders(url: string, token: string): Promise<ServerReminder[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/reminders`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /reminders failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { reminders?: unknown }).reminders)
      ? (data as { reminders: unknown[] }).reminders
      : [];
  return list.map(normalizeReminder).filter((r): r is ServerReminder => r !== null);
}

export async function createReminder(
  url: string,
  token: string,
  params: { title: string; triggerAt: number; repeat?: ReminderRepeat }
): Promise<ServerReminder> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/reminders`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({
      title: params.title,
      trigger_at: params.triggerAt,
      triggerAt: params.triggerAt,
      repeat: params.repeat ?? 'none',
    }),
  });
  if (!res.ok) throw new Error(`POST /reminders failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  const normalized = normalizeReminder(data);
  if (!normalized) throw new Error('Invalid reminder response');
  return normalized;
}

export async function deleteReminder(
  url: string,
  token: string,
  id: string
): Promise<{ ok: boolean }> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/reminders/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`DELETE /reminders/${id} failed (HTTP ${res.status})`);
  return { ok: true };
}

export async function fetchGoals(url: string, token: string): Promise<ServerGoal[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/goals`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /goals failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { goals?: unknown }).goals)
      ? (data as { goals: unknown[] }).goals
      : [];
  return list.map(normalizeGoal).filter((g): g is ServerGoal => g !== null);
}

export async function createGoal(
  url: string,
  token: string,
  params: { title: string; steps: string[] }
): Promise<ServerGoal> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/goals`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify(params),
  });
  if (!res.ok) throw new Error(`POST /goals failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;
  const normalized = normalizeGoal(data);
  if (!normalized) throw new Error('Invalid goal response');
  return normalized;
}

export async function toggleGoalStep(
  url: string,
  token: string,
  goalId: string,
  stepIndex: number,
  done: boolean
): Promise<ServerGoal | null> {
  const base = normalizeUrl(url);
  const res = await fetch(
    `${base}/goals/${encodeURIComponent(goalId)}/steps/${stepIndex}`,
    {
      method: 'POST',
      mode: 'cors',
      headers: buildHeaders(token, true),
      body: JSON.stringify({ done }),
    }
  );
  if (!res.ok) throw new Error(`POST /goals/${goalId}/steps/${stepIndex} failed (HTTP ${res.status})`);
  const data = (await res.json().catch(() => null)) as unknown;
  return normalizeGoal(data);
}

export async function deleteGoal(
  url: string,
  token: string,
  goalId: string
): Promise<{ ok: boolean }> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/goals/${encodeURIComponent(goalId)}`, {
    method: 'DELETE',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`DELETE /goals/${goalId} failed (HTTP ${res.status})`);
  return { ok: true };
}

export async function uploadDocument(
  url: string,
  token: string,
  filename: string,
  text: string
): Promise<ServerArtifact> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/documents`, {
    method: 'POST',
    mode: 'cors',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ filename, text }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `POST /documents failed (HTTP ${res.status})`);
  }
  return (await res.json()) as ServerArtifact;
}

export async function fetchActivity(url: string, token: string): Promise<ActivityEntry[]> {
  const base = normalizeUrl(url);
  const res = await fetch(`${base}/activity`, {
    method: 'GET',
    mode: 'cors',
    headers: buildHeaders(token, false),
  });
  if (!res.ok) throw new Error(`GET /activity failed (HTTP ${res.status})`);
  const data = (await res.json()) as unknown;

  const rawList: unknown[] = [];
  if (Array.isArray(data)) {
    rawList.push(...data);
  } else if (data && typeof data === 'object') {
    const rec = data as { actions?: unknown; entries?: unknown; approvals?: unknown };
    if (Array.isArray(rec.actions)) rawList.push(...rec.actions);
    if (Array.isArray(rec.entries)) rawList.push(...rec.entries);
    if (Array.isArray(rec.approvals)) rawList.push(...rec.approvals);
  }

  return rawList
    .map((item, idx) => normalizeActivity(item, idx))
    .filter((entry): entry is ActivityEntry => entry !== null)
    .sort((a, b) => b.timestamp - a.timestamp);
}
