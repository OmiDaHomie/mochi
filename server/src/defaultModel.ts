import type { StoredMessage } from './db.ts';
import type { ChatFn } from './ollama.ts';

/** Small enough to leave room for other programs on a 16 GB card, calls tools, and reads photos. */
export const DEFAULT_MODEL = 'qwen3.5:9b';
/** The default before, which people who never chose a model have installed. */
export const OLD_DEFAULT_MODEL = 'qwen3:14b';

/** Downloads a model with Ollama. It carries on where an earlier try stopped. */
export async function pullModel(ollamaUrl: string, model: string, onPercent: (percent: number) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`${ollamaUrl}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(pullProblem(await res.text()));
  const parts = new Map<string, { total: number; completed: number }>();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  const read = (line: string) => {
    if (!line.trim()) return;
    const p = JSON.parse(line) as { status?: string; error?: string; digest?: string; total?: number; completed?: number };
    if (p.error) throw new Error(pullProblem(p.error));
    if (p.status === 'success') done = true;
    if (!p.digest || !p.total) return;
    parts.set(p.digest, { total: p.total, completed: p.completed ?? 0 });
    const all = [...parts.values()];
    onPercent(Math.floor((100 * all.reduce((n, x) => n + x.completed, 0)) / all.reduce((n, x) => n + x.total, 0)));
  };
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    lines.forEach(read);
  }
  read(buffer);
  if (!done) throw new Error('The download stopped early.');
}

function pullProblem(text: string): string {
  if (/file does not exist|not found|manifest unknown/i.test(text)) return 'There is no model with that name. Check the spelling on ollama.com.';
  if (/newer version/i.test(text)) return 'Ollama is too old for this model. Update the Ollama app.';
  if (/no space|not enough space/i.test(text)) return 'There is not enough free disk space.';
  return `Ollama said: ${text.slice(0, 200)}`;
}

/** Whether a model answers after using a tool. Some come back empty there, which makes them useless for Mochi. */
export async function answersAfterTool(chat: ChatFn): Promise<boolean> {
  const messages: StoredMessage[] = [
    { role: 'system', content: 'You are a helpful assistant. Answer in one short sentence.' },
    { role: 'user', content: 'What time is it?' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'pc_get_time', arguments: {} } }] },
    { role: 'tool', content: '{"time":"14:05"}' },
  ];
  for (let i = 0; i < 2; i++) {
    const answer = await chat({ messages, tools: true });
    if (answer.content.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()) return true;
  }
  return false;
}

export interface ReplaceModelDeps {
  /** The model in use now, or null when the person chose another one meanwhile. */
  stillWanted: () => boolean;
  ready: () => Promise<boolean>;
  installed: () => Promise<boolean>;
  pull: () => Promise<void>;
  works: () => Promise<boolean>;
  use: () => void;
}

/** Gets the default model and switches to it only once it is there and works. Until then nothing changes. */
export async function switchToDefault({ stillWanted, ready, installed, pull, works, use }: ReplaceModelDeps): Promise<boolean> {
  if (!(await ready())) throw new Error('Ollama is not answering. Open the Ollama app.');
  if (!(await installed())) await pull();
  if (!stillWanted()) return false;
  if (!(await works())) throw new Error('The new model gave empty answers.');
  if (!stillWanted()) return false;
  use();
  return true;
}
