import { execFile, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_ROOT = resolve(import.meta.dirname, '..', '..');

export interface UpdateStatus {
  supported: boolean;
  canUpdate: boolean;
  reason?: string;
  behind: number;
  current?: { sha: string; date: string; subject: string };
  latest?: { sha: string; date: string; subject: string };
  commits: Array<{ sha: string; subject: string }>;
  lastResult: { ok: boolean; message: string; finishedAt: number } | null;
}

export interface Updater {
  /** `fetch` contacts the git remote. Without it nothing leaves the PC. */
  status(opts: { fetch: boolean }): Promise<UpdateStatus>;
  /** Hands over to scripts/update.mjs, which waits for Mochi to close, updates it and starts it again. */
  start(opts: { desktopPid?: number }): void;
}

export function createUpdater(root = DEFAULT_ROOT, exit: () => void = () => process.exit(0)): Updater {
  const script = resolve(root, 'scripts', 'update.mjs');
  let starting = false;
  return {
    async status({ fetch }) {
      const { stdout } = await execFileAsync(process.execPath, [script, fetch ? '--check' : '--status'], {
        cwd: root,
        windowsHide: true,
        timeout: 130_000,
      });
      return JSON.parse(stdout) as UpdateStatus;
    },
    start({ desktopPid }) {
      if (starting) return;
      starting = true;
      const pids = [process.pid, ...(desktopPid ? [desktopPid] : [])];
      const child = spawn(
        process.execPath,
        [script, '--apply', ...pids.flatMap((p) => ['--wait-pid', String(p)]), '--relaunch', desktopPid ? 'desktop' : 'server'],
        { cwd: root, detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.once('error', () => {
        starting = false;
      });
      child.once('spawn', () => {
        child.unref();
        setTimeout(exit, 700); // long enough for the HTTP response to go out
      });
    },
  };
}
