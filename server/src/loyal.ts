import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { openAiChat, selectTools, type ChatFn, type ModelStatus } from './ollama.ts';

export const LOYAL_MODEL = 'loyal-6gb';

const SERVER_DIR = resolve(import.meta.dirname, '..');
const INSTALL_HINT = 'Loyal 6GB is not installed. Close Mochi and run "npm.cmd run loyal" in its folder.';

export interface LoyalOptions {
  engine?: string;
  model?: string;
  logFile?: string;
  /** Arguments placed before the engine's own, for tests that run a stand-in through node. */
  prefixArgs?: string[];
  startTimeoutMs?: number;
}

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
 * Runs Loyal 6GB in a patched llama.cpp server that Mochi starts on the first message and stops with itself.
 * The engine listens on localhost only, behind a key made for this run.
 */
export function createLoyal(opts: LoyalOptions = {}) {
  const engine = opts.engine ?? resolve(SERVER_DIR, 'models', 'loyal', 'engine', 'llama-server.exe');
  const model = opts.model ?? resolve(SERVER_DIR, 'models', 'loyal', 'loyal-6gb.gguf');
  const logFile = opts.logFile ?? resolve(SERVER_DIR, 'logs', 'loyal-engine.log');
  // Frees the graphics memory soon after the last message, so games get it back. The next message reloads it.
  const idleSeconds = Math.max(30, Number(process.env.LOYAL_IDLE_SECONDS) || 300);
  const key = randomBytes(24).toString('hex');
  let child: ChildProcess | null = null;
  let starting: Promise<string> | null = null;
  let baseUrl = '';

  const installed = () => existsSync(engine) && existsSync(model);

  async function start(): Promise<string> {
    if (!installed()) throw new Error(INSTALL_HINT);
    const port = await freePort();
    mkdirSync(dirname(logFile), { recursive: true });
    const args = [
      ...(opts.prefixArgs ?? []),
      '--model', model, '--alias', LOYAL_MODEL,
      '--host', '127.0.0.1', '--port', String(port),
      '--ctx-size', '16384', '--parallel', '1', '--n-gpu-layers', '99', '--cache-ram', '1024',
      '--jinja', '--reasoning', 'off', '--no-ui',
      '--sleep-idle-seconds', String(idleSeconds),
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
      }
    });

    const until = Date.now() + (opts.startTimeoutMs ?? 180_000);
    while (Date.now() < until) {
      if (ended) throw new Error(`Loyal 6GB could not start: ${ended}. Details: server/logs/loyal-engine.log`);
      const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) return (baseUrl = `http://127.0.0.1:${port}/v1`);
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
    child?.kill();
    child = null;
    starting = null;
  };
  process.once('exit', stop);

  const chat: ChatFn = async ({ messages, tools, onToken, signal }) => {
    const base = await ready();
    signal?.throwIfAborted();
    return openAiChat(base, LOYAL_MODEL, messages, selectTools(tools), onToken, signal, {
      label: 'Loyal 6GB',
      apiKey: key,
      // No presence penalty: the model card says to drop it when names and ids must be repeated exactly.
      params: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 0 },
    });
  };

  /** Stays "reachable" while the engine is not running yet: the first message starts it. */
  const status = async (): Promise<ModelStatus> =>
    installed() ? { reachable: true, modelInstalled: true } : { reachable: false, modelInstalled: false, error: INSTALL_HINT };

  return { chat, status, stop, ready, endpoint: () => ({ baseUrl, key }) };
}
