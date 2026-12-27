import type { OllamaModel } from '../types';

export interface ParsedNdjsonChunk {
  content?: string;
  done?: boolean;
  evalCount?: number;
  evalDuration?: number;
}

export interface StreamChatParams {
  host: string;
  model: string;
  messages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
    images?: string[];
  }>;
  stream: boolean;
  format?: 'json';
  signal?: AbortSignal;
  onToken: (delta: string, tokPerSec: number) => void;
}

export interface StreamChatResult {
  content: string;
  tokensPerSec: number;
}

function normalizeHost(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:11434';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function createTimeoutController(timeoutMs: number, externalSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function testConnection(
  host: string
): Promise<{ ok: boolean; pingMs: number; version?: string; error?: string }> {
  const base = normalizeHost(host);
  const started = nowMs();
  const { controller, cleanup } = createTimeoutController(4000);

  try {
    let res = await fetch(`${base}/api/version`, {
      method: 'GET',
      mode: 'cors',
      signal: controller.signal,
    });

    if (res.status === 404) {
      res = await fetch(`${base}/api/tags`, {
        method: 'GET',
        mode: 'cors',
        signal: controller.signal,
      });
    }

    const pingMs = Math.max(1, Math.round(nowMs() - started));
    if (!res.ok) {
      return { ok: false, pingMs, error: `HTTP ${res.status}` };
    }

    let version: string | undefined;
    try {
      const data = (await res.json()) as { version?: string };
      if (typeof data.version === 'string' && data.version.trim()) {
        version = data.version.startsWith('v') ? data.version : `v${data.version}`;
      }
    } catch {
      // Non-JSON or /api/tags response without version
    }

    return { ok: true, pingMs, version };
  } catch (err) {
    const pingMs = Math.max(1, Math.round(nowMs() - started));
    const message = err instanceof Error ? err.message : 'Unable to reach Ollama host';
    return { ok: false, pingMs, error: message };
  } finally {
    cleanup();
  }
}

function inferParameterSize(name: string, explicit?: string): string | undefined {
  if (explicit && explicit.trim()) return explicit.trim().toUpperCase();
  const match = name.match(/:(\d+(?:\.\d+)?[bm])\b/i);
  return match ? match[1].toUpperCase() : undefined;
}

export async function fetchModels(host: string): Promise<OllamaModel[]> {
  const base = normalizeHost(host);
  const { controller, cleanup } = createTimeoutController(5000);

  try {
    const res = await fetch(`${base}/api/tags`, {
      method: 'GET',
      mode: 'cors',
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Ollama /api/tags returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      models?: Array<{
        name: string;
        size?: number;
        details?: { parameter_size?: string };
      }>;
    };

    const list = Array.isArray(data.models) ? data.models : [];
    return list.map((m) => {
      const sizeBytes = typeof m.size === 'number' ? m.size : undefined;
      return {
        name: m.name,
        parameterSize: inferParameterSize(m.name, m.details?.parameter_size),
        sizeBytes,
      };
    });
  } finally {
    cleanup();
  }
}

export function parseOllamaNdjsonLine(line: string): ParsedNdjsonChunk | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as {
      message?: { content?: string };
      response?: string;
      done?: boolean;
      eval_count?: number;
      eval_duration?: number;
    };

    if (!parsed || typeof parsed !== 'object') return null;

    const content =
      typeof parsed.message?.content === 'string'
        ? parsed.message.content
        : typeof parsed.response === 'string'
          ? parsed.response
          : undefined;

    return {
      content,
      done: typeof parsed.done === 'boolean' ? parsed.done : undefined,
      evalCount: typeof parsed.eval_count === 'number' ? parsed.eval_count : undefined,
      evalDuration: typeof parsed.eval_duration === 'number' ? parsed.eval_duration : undefined,
    };
  } catch {
    return null;
  }
}

export async function streamChat(params: StreamChatParams): Promise<StreamChatResult> {
  const { host, model, messages, stream, format, signal, onToken } = params;
  const base = normalizeHost(host);

  try {
    const started = nowMs();
    const payload: Record<string, unknown> = {
      model,
      messages,
      stream,
      think: false,
      keep_alive: '30m',
      options: { num_predict: 512 },
    };
    if (format) {
      payload.format = format;
    }

    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      throw new Error(`Ollama /api/chat returned HTTP ${res.status}`);
    }

    if (!stream || !res.body) {
      const raw = await res.text();
      const parsed = parseOllamaNdjsonLine(raw);
      const content = parsed?.content ?? '';
      const elapsedSec = Math.max((nowMs() - started) / 1000, 0.05);
      const tokensPerSec =
        parsed?.evalCount && parsed?.evalDuration
          ? Math.round(parsed.evalCount / (parsed.evalDuration / 1e9))
          : Math.max(1, Math.round((content.length / 4) / elapsedSec));

      if (content) {
        onToken(content, tokensPerSec);
      }
      return { content, tokensPerSec };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let chunkCount = 0;
    let finalTokPerSec = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const parsed = parseOllamaNdjsonLine(line);
        if (!parsed) continue;

        if (parsed.content) {
          content += parsed.content;
          chunkCount += 1;
          const elapsedSec = Math.max((nowMs() - started) / 1000, 0.05);
          const liveRate = Math.max(1, Math.round(chunkCount / elapsedSec));
          finalTokPerSec = liveRate;
          onToken(parsed.content, liveRate);
        }

        if (parsed.done && parsed.evalCount && parsed.evalDuration && parsed.evalDuration > 0) {
          finalTokPerSec = Math.max(1, Math.round(parsed.evalCount / (parsed.evalDuration / 1e9)));
        }
      }
    }

    if (buffer.trim()) {
      const parsed = parseOllamaNdjsonLine(buffer);
      if (parsed?.content) {
        content += parsed.content;
        chunkCount += 1;
        const elapsedSec = Math.max((nowMs() - started) / 1000, 0.05);
        finalTokPerSec = Math.max(1, Math.round(chunkCount / elapsedSec));
        onToken(parsed.content, finalTokPerSec);
      }
      if (parsed?.done && parsed.evalCount && parsed.evalDuration && parsed.evalDuration > 0) {
        finalTokPerSec = Math.max(1, Math.round(parsed.evalCount / (parsed.evalDuration / 1e9)));
      }
    }

    return {
      content,
      tokensPerSec: finalTokPerSec,
    };
  } catch (err) {
    if (signal?.aborted || !(err instanceof TypeError)) throw err;
    throw new Error(`Ollama is not answering at ${base}. Start it on your PC and try again.`);
  }
}
