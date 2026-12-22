import type { OllamaModel } from '../types';
import type { MuseReply } from './cardProtocol';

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
  fallbackUsed: boolean;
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
      const vramGb =
        typeof sizeBytes === 'number' && sizeBytes > 0
          ? Number((sizeBytes / 1_073_741_824).toFixed(1))
          : undefined;
      return {
        name: m.name,
        parameterSize: inferParameterSize(m.name, m.details?.parameter_size),
        vramGb,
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

function buildLocalFallbackReply(prompt: string, model: string): string {
  const q = prompt.toLowerCase();
  if (q.includes('hardware') || q.includes('vram') || q.includes('gpu') || q.includes('stats')) {
    return `Local PC status (${model}): Your local Ollama host (127.0.0.1:11434) or Mochi server (http://127.0.0.1:8787) is currently unreachable. Start Ollama and the local Mochi server to view live hardware stats.`;
  }
  if (q.includes('folder') || q.includes('photo') || q.includes('album')) {
    return `Local preview: Mochi couldn't reach your local PC server at http://127.0.0.1:8787 just now. Start the Mochi server and Ollama (port 11434) to inspect your local folders.`;
  }
  if (q.includes('kyoto') || q.includes('japan') || q.includes('itinerary')) {
    return `Here is a crisp 3-day Kyoto plan (offline preview while your local server is unreachable):\n• Day 1: Arashiyama dawn walk, Tenryu-ji garden, and Katsura River.\n• Day 2: Fushimi Inari early climb, Tofuku-ji maples, and Gion tea house.\n• Day 3: Philosopher's Path, Nanzen-ji aqueduct, and Nishiki Market dinner.`;
  }
  return `Offline local preview (${model}): I couldn't reach Ollama on port 11434 or the Mochi server at http://127.0.0.1:8787 just now. Start your local server to resume live streaming.`;
}

function buildJsonFallbackReply(prompt: string, model: string): string {
  const q = prompt.toLowerCase();
  let reply: MuseReply;

  if (q.includes('lisbon')) {
    reply = {
      say: 'I put together a calm Saturday loop through Príncipe Real and Graça with minimal hills and quiet cafés. Want me to save the prep checklist to your tasks?',
      cards: [
        {
          type: 'timeline',
          title: 'Quiet Saturday in Lisbon',
          stops: [
            { label: 'Copenhagen Coffee Lab, Príncipe Real', time: '9:30 AM', note: 'Sunny window tables before the rush' },
            { label: 'Jardim Botânico de Lisboa', time: '11:00 AM', note: 'Shaded palms and quiet benches' },
            { label: 'Miradouro da Senhora do Monte', time: '4:30 PM', note: 'Golden-hour view over the Tagus' },
          ],
        },
        {
          type: 'checklist',
          title: 'Saturday Prep',
          items: [
            { text: 'Charge camera & bring sunglasses', done: false },
            { text: 'Book a quiet dinner table in Santos', done: false },
            { text: 'Top up Navegante transit card', done: false },
          ],
        },
      ],
      chips: ['Add quiet lunch spots', 'Swap to Alfama', 'Check sunset time'],
    };
  } else if (q.includes('hardware') || q.includes('vram') || q.includes('gpu') || q.includes('stats')) {
    reply = {
      say: `Your local PC server is currently offline, so live stats for ${model} aren't available yet. Start Ollama (11434) and Mochi (http://127.0.0.1:8787) to refresh automatically.`,
      cards: [
        {
          type: 'summary',
          title: 'Local PC Status (Offline)',
          rows: [
            { label: 'Model', value: model },
            { label: 'Agent Server', value: 'http://127.0.0.1:8787' },
            { label: 'Ollama', value: 'http://127.0.0.1:11434' },
            { label: 'Connection', value: 'Offline Preview' },
          ],
        },
      ],
      chips: ['Test Ollama connection', 'Switch to smaller model', 'Show local models'],
    };
  } else if (q.includes('lunch') || q.includes('dinner') || q.includes('coffee') || q.includes('spot') || q.includes('place')) {
    reply = {
      say: 'Here are three calm, well-loved spots nearby that stay relaxed even on weekends. Tell me which vibe fits best and I can map the walk.',
      cards: [
        {
          type: 'places',
          title: 'Quiet Local Picks',
          items: [
            { name: 'Prado Mercearia', rating: '4.7', hours: '10:00–19:00', distance: '8 min walk', note: 'Seasonal plates & natural wine' },
            { name: 'Fábrica Coffee Roasters', rating: '4.6', hours: '8:30–18:00', distance: '5 min walk', note: 'Quiet inner courtyard' },
            { name: 'Taberna da Rua das Flores', rating: '4.8', hours: '12:30–22:00', distance: '12 min walk', note: 'Small chalkboard menu' },
          ],
        },
      ],
      chips: ['Plan the walking route', 'Save to Notebook', 'Find a bakery too'],
    };
  } else if (q.includes('kyoto') || q.includes('japan') || q.includes('itinerary')) {
    reply = {
      say: 'I organized a calm 3-day Kyoto flow around your favorite neighborhoods so you beat the crowds. Ready to save the packing checklist?',
      cards: [
        {
          type: 'timeline',
          title: 'Kyoto Autumn Highlights',
          stops: [
            { label: 'Arashiyama Bamboo & Tenryu-ji', time: 'Day 1 • 7:30 AM', note: 'Early light along Katsura River' },
            { label: 'Fushimi Inari & Tofuku-ji', time: 'Day 2 • 8:00 AM', note: 'Peak crimson maple bridge' },
            { label: "Philosopher's Path & Nishiki Market", time: 'Day 3 • 10:00 AM', note: 'Unrushed canal stroll and dinner' },
          ],
        },
        {
          type: 'checklist',
          title: 'Kyoto Trip Prep',
          items: [
            { text: 'Reserve Shinkansen window seats', done: false },
            { text: 'Download offline Kansai map', done: false },
          ],
        },
      ],
      chips: ['Add tea houses', 'Check local folder', 'Estimate transit time'],
    };
  } else {
    reply = {
      say: `Your Ollama host is unreachable right now, so I drafted a quick local preview (${model}) to keep things moving. Once your home PC is awake, live answers will resume automatically.`,
      cards: [
        {
          type: 'checklist',
          title: 'Quick Next Steps',
          items: [
            { text: 'Start Mochi server on http://127.0.0.1:8787', done: false },
            { text: 'Verify Ollama is listening on port 11434', done: false },
            { text: 'Tap Test Connection in Local Settings', done: false },
          ],
        },
      ],
      chips: ['Plan a quiet Saturday in Lisbon', 'Show hardware stats', 'Plan Kyoto itinerary'],
    };
  }

  return JSON.stringify(reply);
}

async function streamLocalFallback(
  prompt: string,
  model: string,
  format: 'json' | undefined,
  signal: AbortSignal | undefined,
  onToken: (delta: string, tokPerSec: number) => void
): Promise<StreamChatResult> {
  const text =
    format === 'json' ? buildJsonFallbackReply(prompt, model) : buildLocalFallbackReply(prompt, model);
  const tokens = format === 'json' ? [text] : (text.match(/\S+\s*/g) ?? [text]);
  const simulatedTokPerSec = 42;
  let content = '';

  for (const token of tokens) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    content += token;
    onToken(token, simulatedTokPerSec);
    await new Promise((resolve) => setTimeout(resolve, format === 'json' ? 30 : 12));
  }

  return {
    content,
    tokensPerSec: simulatedTokPerSec,
    fallbackUsed: true,
  };
}

export async function streamChat(params: StreamChatParams): Promise<StreamChatResult> {
  const { host, model, messages, stream, format, signal, onToken } = params;
  const base = normalizeHost(host);
  const lastUserPrompt =
    [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';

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
      return { content, tokensPerSec, fallbackUsed: false };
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
      fallbackUsed: false,
    };
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    return streamLocalFallback(lastUserPrompt, model, format, signal, onToken);
  }
}
