import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { openAiChat, selectTools, type ChatFn, type ModelStatus } from './ollama.ts';

export const LOYAL_MODEL = 'loyal-6gb';
/** Size of the model file. */
export const LOYAL_BYTES = 6_163_839_520;

const SERVER_DIR = resolve(import.meta.dirname, '..');
const INSTALL_HINT = 'Loyal 6GB is not installed. Close Mochi and run "npm.cmd run loyal" in its folder.';

export interface LoyalOptions {
  engine?: string;
  model?: string;
  logFile?: string;
  /** Arguments placed before the engine's own, for tests that run a stand-in through node. */
  prefixArgs?: string[];
  startTimeoutMs?: number;
  /** The fixed start of every system prompt. With it, the engine keeps the rules and tools read between starts. */
  rules?: string;
  warmDir?: string;
  idleSeconds?: number;
}

const CONTEXT_TOKENS = '16384';
const WARM_FILE = /^(?:new-)?warm-[0-9a-f]{16}\.bin$/;

const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

/**
 * Runs Loyal 6GB in a patched llama.cpp server that Mochi starts when it is needed and stops when idle or with itself.
 * The engine listens on localhost only, behind a key made for this run.
 */
export function createLoyal(opts: LoyalOptions = {}) {
  const engine = opts.engine ?? resolve(SERVER_DIR, 'models', 'loyal', 'engine', 'llama-server.exe');
  const model = opts.model ?? resolve(SERVER_DIR, 'models', 'loyal', 'loyal-6gb.gguf');
  const logFile = opts.logFile ?? resolve(SERVER_DIR, 'logs', 'loyal-engine.log');
  // Frees the graphics memory soon after the last message, so games get it back. The next message reloads it.
  const idleSeconds = opts.idleSeconds ?? Math.max(30, Number(process.env.LOYAL_IDLE_SECONDS) || 300);
  const warmDir = opts.warmDir ?? resolve(SERVER_DIR, 'models', 'loyal', 'warm');
  const key = randomBytes(24).toString('hex');
  let child: ChildProcess | null = null;
  let starting: Promise<string> | null = null;
  let baseUrl = '';
  let up = false;
  let active = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  const installed = () => existsSync(engine) && existsSync(model);

  /**
   * Gives a fresh engine the rules and tools already read, from disk when possible.
   * Only that fixed text is saved, never memories or chats.
   */
  async function warmUp(root: string, rules: string): Promise<void> {
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${root}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`${path} ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as Record<string, unknown>;
    };
    const { prompt } = await post('/apply-template', {
      messages: [{ role: 'system', content: rules }, { role: 'user', content: 'hi' }],
      tools: selectTools(true),
    });
    const at = typeof prompt === 'string' ? prompt.indexOf(rules) : -1;
    if (at < 0) throw new Error('the rules are not in the prompt');
    // Stops before the last word: its token could change with the text that follows.
    const prefix = (prompt as string).slice(0, (prompt as string).lastIndexOf(' ', at + rules.length - 1));

    const stamp = [model, engine].map((f) => `${statSync(f).size}:${statSync(f).mtimeMs}`);
    const id = createHash('sha256').update([...stamp, CONTEXT_TOKENS, prefix].join('\n')).digest('hex').slice(0, 16);
    const name = `warm-${id}.bin`;
    if (existsSync(resolve(warmDir, name))) {
      try {
        await post('/slots/0?action=restore', { filename: name });
        return;
      } catch (e) {
        console.warn(`[loyal] Saved state not usable, reading again: ${(e as Error).message}`);
      }
    }
    await post('/completion', { prompt: prefix, n_predict: 0, cache_prompt: true });
    await post('/slots/0?action=save', { filename: `new-${name}` });
    // The files are large, so only the current one stays.
    for (const f of readdirSync(warmDir)) if (WARM_FILE.test(f) && f !== `new-${name}`) rmSync(resolve(warmDir, f), { force: true });
    renameSync(resolve(warmDir, `new-${name}`), resolve(warmDir, name));
  }

  async function start(): Promise<string> {
    if (!installed()) throw new Error(INSTALL_HINT);
    const port = await freePort();
    mkdirSync(dirname(logFile), { recursive: true });
    if (opts.rules) mkdirSync(warmDir, { recursive: true });
    const args = [
      ...(opts.prefixArgs ?? []),
      '--model', model, '--alias', LOYAL_MODEL,
      '--host', '127.0.0.1', '--port', String(port),
      '--ctx-size', CONTEXT_TOKENS, '--parallel', '1', '--n-gpu-layers', '99', '--cache-ram', '4096',
      '--jinja', '--reasoning', 'off', '--no-ui',
      ...(opts.rules ? ['--slot-save-path', warmDir] : []),
      // Mochi stops the engine first. This frees the graphics memory if Mochi itself was killed.
      '--sleep-idle-seconds', String(Math.ceil(idleSeconds) + 60),
      '--log-file', logFile,
    ];
    const proc = spawn(engine, args, {
      cwd: dirname(engine),
      env: { ...process.env, LLAMA_API_KEY: key },
      stdio: 'ignore',
      windowsHide: true,
    });
    child = proc;
    let ended: string | null = null;
    proc.once('error', (e) => (ended = e.message));
    proc.once('exit', (code) => {
      ended ??= `it closed with code ${code}`;
      if (child === proc) {
        child = null;
        starting = null;
        up = false;
      }
    });

    const until = Date.now() + (opts.startTimeoutMs ?? 180_000);
    while (Date.now() < until) {
      if (ended) throw new Error(`Loyal 6GB could not start: ${ended}. Details: server/logs/loyal-engine.log`);
      const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) {
        const root = `http://127.0.0.1:${port}`;
        if (opts.rules) {
          // Without this the first reply is slower, but still works.
          await warmUp(root, opts.rules).catch((e: unknown) => console.warn(`[loyal] Could not warm up: ${(e as Error).message}`));
        }
        if (child !== proc) throw new Error('Loyal 6GB was stopped while it was starting.');
        up = true;
        return (baseUrl = `${root}/v1`);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    proc.kill();
    throw new Error('Loyal 6GB took too long to start. Details: server/logs/loyal-engine.log');
  }

  const ready = () => {
    starting ??= start().catch((e: unknown) => {
      starting = null;
      throw e;
    });
    return starting;
  };
  const stop = () => {
    clearTimeout(idleTimer);
    child?.kill();
    child = null;
    starting = null;
    up = false;
  };
  process.once('exit', stop);

  /** Runs something on the engine, and stops the engine when nothing has used it for a while. */
  async function use<T>(work: (base: string) => Promise<T>): Promise<T> {
    active++;
    clearTimeout(idleTimer);
    try {
      return await work(await ready());
    } finally {
      active--;
      if (active === 0 && child) {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(stop, idleSeconds * 1000);
        idleTimer.unref();
      }
    }
  }

  /** Gets the model ready before the first message. Failures show up when a message is sent. */
  const warm = async (): Promise<void> => {
    if (installed()) await use(async () => {}).catch(() => {});
  };

  const chat: ChatFn = ({ messages, tools, onToken, signal, onWaking, onStats }) => {
    const askedAt = performance.now();
    const waking = !up;
    if (waking) onWaking?.();
    return use((base) => {
      signal?.throwIfAborted();
      if (waking) onStats?.({ loadMs: Math.round(performance.now() - askedAt) });
      return openAiChat(base, LOYAL_MODEL, messages, selectTools(tools), onToken, signal, {
        label: 'Loyal 6GB',
        apiKey: key,
        // No presence penalty: the model card says to drop it when names and ids must be repeated exactly.
        params: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 0 },
        onStats,
      });
    });
  };

  /** Stays "reachable" while the engine is not running yet: the first message starts it. */
  const status = async (): Promise<ModelStatus> =>
    installed() ? { reachable: true, modelInstalled: true } : { reachable: false, modelInstalled: false, error: INSTALL_HINT };

  /** Deletes the model, its engine and its saved state from the disk. */
  const remove = async (): Promise<void> => {
    stop();
    // Windows keeps the files locked until the engine has really ended.
    await rm(dirname(model), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  };

  return { chat, status, stop, ready, warm, remove, loaded: () => child !== null, endpoint: () => ({ baseUrl, key }) };
}
