import { pullModel } from './defaultModel.ts';

/** A reason worded for the person, that isn't a fault in Mochi. */
export class ModelStoreError extends Error {}

/** What someone typed or pasted ("ollama pull x", a page on ollama.com) as a model name. */
export function modelName(typed: string): string {
  const name = typed
    .trim()
    .replace(/^ollama\s+(?:pull|run)\s+/i, '')
    .replace(/^https?:\/\/(?:www\.)?/i, '')
    .replace(/^huggingface\.co\//i, 'hf.co/')
    .replace(/^ollama\.com\/(?:library\/)?/i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
  if (name.length > 200 || !/^[a-z0-9][\w.-]*(?:\/[\w.-]+)*(?::[\w.-]+)?$/i.test(name)) {
    throw new ModelStoreError('That is not a model name. It looks like qwen3.5:9b.');
  }
  // A name can point to any server on the internet. These two are the ones people know.
  if (/^[^/]+\.[^/]+\/.+\//.test(name) && !/^hf\.co\//i.test(name)) {
    throw new ModelStoreError('Mochi only adds models from ollama.com and Hugging Face.');
  }
  if (/[:-]cloud$/i.test(name)) {
    throw new ModelStoreError("That model runs on Ollama's servers, so your chats would leave this PC. Choose one without \"cloud\" in its name.");
  }
  return name;
}

/** Whether Mochi can use the model at all: without tools, Ollama refuses every message. */
export async function canUseTools(ollamaUrl: string, model: string): Promise<boolean> {
  try {
    const res = await fetch(`${ollamaUrl}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(5000),
    });
    const { capabilities } = (await res.json()) as { capabilities?: string[] };
    return !capabilities || capabilities.includes('tools');
  } catch {
    return true; // Unknown, so let the person try it.
  }
}

export interface ModelDownload {
  name: string;
  percent: number;
  /** Mochi is getting this one for itself and switches to it, so it can't be cancelled. */
  automatic: boolean;
}

export interface ModelStoreDeps {
  ollamaUrl: string;
  /** Starts Ollama if needed. */
  ready: () => Promise<boolean>;
  current: () => string;
  /** Models Ollama doesn't know about, with how to delete them. */
  special?: Record<string, () => void | Promise<void>>;
}

/** Adds and removes models. One download at a time. */
export function createModelStore({ ollamaUrl, ready, current, special = {} }: ModelStoreDeps) {
  let download: ModelDownload | undefined;
  let controller: AbortController | undefined;
  let notice: { ok: boolean; message: string } | undefined;

  const get = async (name: string, automatic: boolean): Promise<void> => {
    if (download) throw new ModelStoreError(`${download.name} is still downloading. Wait for it, or cancel it first.`);
    const mine: ModelDownload = { name, percent: 0, automatic };
    download = mine;
    controller = new AbortController();
    try {
      await pullModel(ollamaUrl, name, (percent) => (mine.percent = percent), controller.signal);
    } finally {
      download = undefined;
    }
  };

  return {
    state: () => ({ download, notice }),
    /** Waits for the download. For Mochi's own use. */
    getAutomatically: (name: string) => get(name, true),
    /** Starts the download and returns. The outcome is in state(). */
    async add(typed: string): Promise<string> {
      const name = modelName(typed);
      if (!(await ready())) throw new ModelStoreError('Ollama is not answering. Open the Ollama app and try again.');
      if (download) throw new ModelStoreError(`${download.name} is still downloading. Wait for it, or cancel it first.`);
      notice = undefined;
      void get(name, false).then(
        async () => {
          notice = (await canUseTools(ollamaUrl, name))
            ? { ok: true, message: `${name} is ready. Pick it above to use it.` }
            : { ok: false, message: `${name} was added, but it can't use tools, so it doesn't work with Mochi. You can remove it again.` };
        },
        (e: Error) => {
          notice = e.name === 'AbortError' ? { ok: true, message: 'Download cancelled.' } : { ok: false, message: `Could not add ${name}. ${e.message}` };
        },
      );
      return name;
    },
    cancel(): void {
      if (download?.automatic) throw new ModelStoreError('Mochi needs this model itself, so it finishes this download.');
      controller?.abort();
    },
    async remove(name: string): Promise<void> {
      if (name === current()) throw new ModelStoreError('Mochi is using this model. Pick another one first.');
      notice = undefined;
      const own = special[name];
      if (own) return void (await own());
      if (!(await ready())) throw new ModelStoreError('Ollama is not answering. Open the Ollama app and try again.');
      const res = await fetch(`${ollamaUrl}/api/delete`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok && res.status !== 404) throw new ModelStoreError(`Ollama could not remove it: ${(await res.text()).slice(0, 200)}`);
    },
  };
}

export type ModelStore = ReturnType<typeof createModelStore>;
