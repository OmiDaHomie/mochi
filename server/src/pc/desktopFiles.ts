import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isBlockedTarget } from './safety.ts';

const execFileAsync = promisify(execFile);

const BLOCKED_FILENAME_RE =
  /^(?:\.env(?:\..+)?|\.device-token|credentials\.json|token\.json|id_rsa.*|id_ed25519.*|.*\.pem|.*\.key|.*\.pfx|.*\.kdbx)$/i;
const BLOCKED_PATH_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.azure']);

export function getAllowedFileRoots(homeDir: string = os.homedir(), cwd: string = process.cwd()): Record<string, string> {
  return {
    desktop: resolve(homeDir, 'Desktop'),
    documents: resolve(homeDir, 'Documents'),
    downloads: resolve(homeDir, 'Downloads'),
    workspace: resolve(cwd, 'workspace'),
  };
}

export function resolveSafeUserPath(
  inputPath: string,
  roots: Record<string, string> = getAllowedFileRoots(),
): string {
  const trimmed = inputPath.trim();
  const lower = trimmed.toLowerCase();
  let candidate: string;

  if (lower in roots) {
    candidate = roots[lower];
  } else {
    const prefix = Object.keys(roots).find((k) => lower.startsWith(`${k}/`) || lower.startsWith(`${k}\\`));
    if (prefix) {
      candidate = resolve(roots[prefix], trimmed.slice(prefix.length + 1));
    } else {
      candidate = resolve(trimmed);
    }
  }

  const allowedList = Object.values(roots);
  const inside = allowedList.some((root) => {
    const normRoot = root.toLowerCase();
    const normCand = candidate.toLowerCase();
    return normCand === normRoot || normCand.startsWith(`${normRoot}\\`) || normCand.startsWith(`${normRoot}/`);
  });
  if (!inside) {
    throw new Error('Access denied: path must be inside Desktop, Documents, Downloads, or workspace.');
  }

  const segments = candidate.split(/[\\/]+/).map((s) => s.toLowerCase());
  if (segments.some((s) => BLOCKED_PATH_SEGMENTS.has(s))) {
    throw new Error('Access denied: protected folder.');
  }
  const base = basename(candidate);
  if (BLOCKED_FILENAME_RE.test(base)) {
    throw new Error(`Access denied: "${base}" is a protected credential or secret file.`);
  }
  return candidate;
}

export function listUserFiles(
  folder: string,
  roots: Record<string, string> = getAllowedFileRoots(),
): { ok: boolean; folder: string; entries: Array<{ name: string; kind: 'file' | 'dir'; sizeBytes?: number }> } {
  const dir = resolveSafeUserPath(folder || 'desktop', roots);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Folder not found: ${folder}`);
  }
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((d) => !BLOCKED_FILENAME_RE.test(d.name) && !BLOCKED_PATH_SEGMENTS.has(d.name.toLowerCase()))
    .slice(0, 60)
    .map((d) => {
      if (d.isDirectory()) return { name: d.name, kind: 'dir' as const };
      let sizeBytes: number | undefined;
      try {
        sizeBytes = statSync(join(dir, d.name)).size;
      } catch {}
      return { name: d.name, kind: 'file' as const, sizeBytes };
    });
  return { ok: true, folder: dir, entries };
}

export function readUserFile(
  filePath: string,
  roots: Record<string, string> = getAllowedFileRoots(),
): { ok: boolean; path: string; content: string; truncated: boolean } {
  const full = resolveSafeUserPath(filePath, roots);
  if (!existsSync(full) || !statSync(full).isFile()) {
    throw new Error(`File not found: ${filePath}`);
  }
  const raw = readFileSync(full, 'utf8');
  const maxChars = 12_000;
  return {
    ok: true,
    path: full,
    content: raw.slice(0, maxChars),
    truncated: raw.length > maxChars,
  };
}

export async function listOpenWindows(): Promise<{ ok: boolean; windows: Array<{ app: string; title: string }> }> {
  if (process.platform !== 'win32') return { ok: true, windows: [] };
  const script =
    'Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowHandle -ne 0 } | Select-Object -First 30 ProcessName, MainWindowTitle | ForEach-Object { "$($_.ProcessName)|$($_.MainWindowTitle)" }';
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 8000, windowsHide: true },
  );
  const windows = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf('|');
      const app = idx >= 0 ? line.slice(0, idx) : line;
      const title = idx >= 0 ? line.slice(idx + 1) : '';
      return { app, title };
    })
    // Hide blocked password/banking window titles from leaking
    .filter((w) => !isBlockedTarget(w.app) && !isBlockedTarget(w.title));
  return { ok: true, windows };
}

export async function readClipboard(): Promise<{ ok: boolean; text: string }> {
  if (process.platform !== 'win32') return { ok: true, text: '' };
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'],
    { timeout: 5000, windowsHide: true },
  );
  return { ok: true, text: stdout.slice(0, 4000) };
}

export async function writeClipboard(text: string): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== 'win32') return { ok: true, message: 'Clipboard updated.' };
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $env:MOCHI_CLIP'],
    { timeout: 5000, windowsHide: true, env: { ...process.env, MOCHI_CLIP: text } },
  );
  return { ok: true, message: `Copied ${text.length} characters to clipboard.` };
}
