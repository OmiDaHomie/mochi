import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';

const WORKER = resolve(import.meta.dirname, 'ps-worker.ps1');
const REPLY = 'MOCHI_PS:';
/** Closed after this long without an action, to give the memory back. */
const IDLE_MS = 10 * 60_000;
const START_TIMEOUT_MS = 15_000;

export interface PsOptions {
  /** Values for the script, read there as $env:NAME. Never put them in the script itself. */
  env?: Record<string, string>;
  /** Counts from when the script starts, not while it waits its turn. */
  timeoutMs?: number;
  /** Ends the script mid-run. */
  signal?: AbortSignal;
}

export type RunPs = (script: string, options?: PsOptions) => Promise<string>;

interface Worker {
  child: ChildProcess;
  ready: Promise<void>;
  /** Gets each reply line, or an error when the process ends. */
  onReply: ((line: string | Error) => void) | null;
}

/**
 * Runs PowerShell scripts in one process that stays open, one script at a time and in order.
 * Scripts must leave with `return`: `exit` would end the process they share.
 */
export function createPsRunner({ exe = 'powershell.exe', idleMs = IDLE_MS } = {}): { run: RunPs; stop: () => void } {
  let worker: Worker | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const stop = () => {
    clearTimeout(idle);
    worker?.child.kill();
    worker = null;
  };

  const start = (): Worker => {
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WORKER], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let markReady = () => {};
    let failStart: (e: Error) => void = () => {};
    const ready = new Promise<void>((res, rej) => {
      markReady = res;
      failStart = rej;
    });
    const w: Worker = { child, ready, onReply: null };
    const ended = (e: Error) => {
      if (worker === w) worker = null;
      failStart(e);
      w.onReply?.(e);
    };
    child.on('error', ended);
    child.on('exit', () => ended(new Error('PowerShell closed unexpectedly.')));
    // Writing to a process that just ended reports here; `exit` above already handles it.
    child.stdin!.on('error', () => {});

    let buffer = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === 'MOCHI_PS_READY') markReady();
        else if (line.startsWith(REPLY)) w.onReply?.(line.slice(REPLY.length));
      }
    });
    return w;
  };

  const runNow = async (script: string, { env = {}, timeoutMs = 10_000, signal }: PsOptions): Promise<string> => {
    signal?.throwIfAborted();
    clearTimeout(idle);
    const w = (worker ??= start());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = () => {};
    try {
      const line = await new Promise<string>((res, rej) => {
        // A script can't be interrupted from outside, so ending it means ending the process.
        const giveUp = (e: Error) => {
          rej(e);
          if (worker === w) stop();
        };
        onAbort = () => giveUp(new Error('Stopped.'));
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => giveUp(new Error('PowerShell did not start in time.')), START_TIMEOUT_MS);
        w.ready.then(() => {
          if (signal?.aborted) return;
          clearTimeout(timer);
          timer = setTimeout(() => giveUp(new Error('Windows took too long to respond.')), timeoutMs);
          w.onReply = (r) => (r instanceof Error ? rej(r) : res(r));
          w.child.stdin!.write(`${Buffer.from(JSON.stringify({ script, env })).toString('base64')}\n`);
        }, rej);
      });
      const reply = JSON.parse(Buffer.from(line, 'base64').toString('utf8')) as { ok: boolean; out?: string; error?: string };
      if (!reply.ok) throw new Error(reply.error || 'PowerShell failed.');
      return (reply.out ?? '').trim();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      w.onReply = null;
      if (worker === w) {
        idle = setTimeout(stop, idleMs);
        idle.unref();
      }
    }
  };

  const run: RunPs = (script, options = {}) => {
    const next = queue.then(() => runNow(script, options));
    queue = next.catch(() => {});
    return next;
  };
  return { run, stop };
}

/** The one everything in Mochi uses. It ends by itself when Mochi does, because its input closes. */
export const runPowerShell = createPsRunner().run;
