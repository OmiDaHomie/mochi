import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { rankUiElements, verifyActionOutcome } from '../live/verifier.ts';
import { emitOverlay } from './overlayBus.ts';
import type { PlatformAdapter } from './platform.ts';
import { isBlockedTarget, isKillSwitchActive } from './safety.ts';
import { createPlatformAdapter } from './windows.ts';

export interface UiElement {
  id: number;
  name: string;
  role: string;
  controlType?: string;
  value?: string;
  enabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InspectWindowResult {
  ok: boolean;
  hwnd?: string;
  app?: string;
  title?: string;
  elevated?: boolean;
  elements: UiElement[];
  blocked?: boolean;
  error?: string;
}

let uiaWorker: ChildProcess | null = null;
let uiaReady = false;
let uiaStdoutBuf = '';
const uiaReadyWaiters: Array<() => void> = [];
let uiaPending: { resolve: (r: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> } | null = null;
let uiaQueue: Promise<unknown> = Promise.resolve();
let lastSnapshot: InspectWindowResult | null = null;

export function getLastUiSnapshot(): InspectWindowResult | null {
  return lastSnapshot;
}

export function setLastUiSnapshot(snapshot: InspectWindowResult | null): void {
  lastSnapshot = snapshot;
}

export function killUiaWorker(): void {
  if (!uiaWorker) return;
  try {
    uiaWorker.stdin?.write('quit\n');
  } catch {}
  try {
    uiaWorker.kill();
  } catch {}
  uiaWorker = null;
  uiaReady = false;
}

process.on('exit', killUiaWorker);

function ensureUiaWorker(): boolean {
  if (uiaWorker && !uiaWorker.killed) return true;
  const workerPath = resolve(import.meta.dirname, 'uia-worker.ps1');
  if (!existsSync(workerPath)) return false;

  uiaReady = false;
  uiaStdoutBuf = '';
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', workerPath],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  uiaWorker = child;

  // setEncoding keeps letters such as ș whole when they are split between two chunks.
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    uiaStdoutBuf += chunk;
    const lines = uiaStdoutBuf.split(/\r?\n/);
    uiaStdoutBuf = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line === 'MOCHI_UIA_READY') {
        uiaReady = true;
        const waiters = uiaReadyWaiters.splice(0);
        for (const w of waiters) w();
        continue;
      }
      if (line.startsWith('MOCHI_UIA_JSON:') && uiaPending) {
        const pending = uiaPending;
        uiaPending = null;
        clearTimeout(pending.timer);
        try {
          const parsed = JSON.parse(line.slice('MOCHI_UIA_JSON:'.length)) as Record<string, unknown>;
          pending.resolve(parsed);
        } catch {
          pending.resolve({ ok: false, elements: [], error: 'Invalid UIA worker payload.' });
        }
      }
    }
  });

  child.on('exit', () => {
    if (uiaWorker === child) {
      uiaWorker = null;
      uiaReady = false;
    }
    const waiters = uiaReadyWaiters.splice(0);
    for (const w of waiters) w();
    if (uiaPending) {
      const pending = uiaPending;
      uiaPending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, elements: [], error: 'UIA worker exited unexpectedly.' });
    }
  });
  return true;
}

function runUiaCommand(command: string): Promise<Record<string, unknown>> {
  const next = uiaQueue.then(() => runUiaCommandExclusive(command));
  uiaQueue = next.catch(() => {});
  return next;
}

async function runUiaCommandExclusive(command: string): Promise<Record<string, unknown>> {
  if (!ensureUiaWorker() || !uiaWorker?.stdin) {
    return { ok: false, elements: [], error: 'UIA worker script not found.' };
  }
  if (!uiaReady) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 8000);
      uiaReadyWaiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }
  if (!uiaWorker?.stdin || !uiaReady) {
    return { ok: false, elements: [], error: 'UIA worker failed to initialize.' };
  }
  if (uiaPending) {
    return { ok: false, elements: [], error: 'UI inspection already in progress.' };
  }

  return new Promise<Record<string, unknown>>((resolvePromise) => {
    const timer = setTimeout(() => {
      if (uiaPending) {
        uiaPending = null;
        killUiaWorker();
        resolvePromise({ ok: false, elements: [], error: 'UI inspection timed out.' });
      }
    }, 8000);
    uiaPending = { resolve: resolvePromise, timer };
    try {
      uiaWorker!.stdin!.write(`${command}\n`);
    } catch (err) {
      clearTimeout(timer);
      uiaPending = null;
      resolvePromise({ ok: false, elements: [], error: err instanceof Error ? err.message : 'UIA write failed.' });
    }
  });
}

async function runUiaInspect(handle?: string): Promise<InspectWindowResult> {
  const raw = await runUiaCommand(handle && /^\d+$/.test(handle) ? `inspect ${handle}` : 'inspect');
  return {
    ok: Boolean(raw.ok),
    hwnd: typeof raw.hwnd === 'string' ? raw.hwnd : undefined,
    app: typeof raw.app === 'string' ? raw.app : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    elevated: Boolean(raw.elevated),
    elements: Array.isArray(raw.elements) ? (raw.elements as UiElement[]) : [],
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  };
}

export interface CursorContextResult {
  ok: boolean;
  x?: number;
  y?: number;
  app?: string;
  title?: string;
  role?: string;
  name?: string;
  value?: string;
  blocked?: boolean;
  error?: string;
}

export async function inspectUnderCursor(): Promise<CursorContextResult> {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Cursor inspection is only supported on Windows.' };
  }
  const raw = await runUiaCommand('cursor');
  const app = typeof raw.app === 'string' ? raw.app : '';
  const title = typeof raw.title === 'string' ? raw.title : '';
  if ((app && isBlockedTarget(app)) || (title && isBlockedTarget(title))) {
    return { ok: false, blocked: true, error: 'Blocked for safety: protected password/banking window.' };
  }
  if (raw.isPassword) {
    return { ok: false, blocked: true, error: 'Blocked for safety: password field under cursor.' };
  }
  return {
    ok: Boolean(raw.ok),
    x: typeof raw.x === 'number' ? raw.x : undefined,
    y: typeof raw.y === 'number' ? raw.y : undefined,
    app,
    title,
    role: typeof raw.role === 'string' ? raw.role : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    value: typeof raw.value === 'string' ? raw.value : undefined,
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  };
}

/** Reads the window with this handle, or the one in front. */
export async function inspectActiveWindow(handle?: string): Promise<InspectWindowResult> {
  if (process.platform !== 'win32') {
    return { ok: false, elements: [], error: 'UI inspection is only supported on Windows.' };
  }
  const res = await runUiaInspect(handle);
  const app = res.app ?? '';
  const title = res.title ?? '';
  if ((app && isBlockedTarget(app)) || (title && isBlockedTarget(title))) {
    lastSnapshot = null;
    return {
      ok: false,
      blocked: true,
      elements: [],
      error: 'Blocked for safety: protected password/banking window.',
    };
  }
  if (res.ok) {
    lastSnapshot = res;
  }
  return res;
}

export function findBestUiElement(elements: UiElement[], query: string | number): UiElement | null {
  if (typeof query === 'number') {
    return elements.find((e) => e.id === query) ?? null;
  }
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const byId = elements.find((e) => e.id === Number(trimmed));
    if (byId) return byId;
  }
  const ranked = rankUiElements(elements, trimmed);
  return ranked.best?.element ?? null;
}

export async function clickUiElement(
  target: string | number,
  deps?: {
    inspectFn?: () => Promise<InspectWindowResult>;
    adapter?: PlatformAdapter;
    snapshot?: InspectWindowResult | null;
  },
): Promise<{
  ok: boolean;
  blocked?: boolean;
  stale?: boolean;
  elevated?: boolean;
  ambiguous?: boolean;
  verified?: boolean;
  matches?: Array<{ id: number; name: string }>;
  element?: UiElement;
  message?: string;
  error?: string;
}> {
  const inspect = deps?.inspectFn ?? (() => inspectActiveWindow());
  const prev = deps?.snapshot !== undefined ? deps.snapshot : lastSnapshot;
  const isNumericTarget = typeof target === 'number' || /^\d+$/.test(String(target).trim());
  if (isNumericTarget && !prev) {
    return { ok: false, stale: true, error: 'No UI snapshot yet — call pc_inspect_ui first.' };
  }

  const prevEl = prev ? findBestUiElement(prev.elements, target) : null;
  if (isNumericTarget && !prevEl) {
    return { ok: false, error: `Element #${target} was not in the last snapshot.` };
  }

  const current = await inspect();
  if (!current.ok || current.blocked) {
    return {
      ok: false,
      blocked: current.blocked,
      error: current.error || 'Could not inspect active window.',
    };
  }
  if ((current.app && isBlockedTarget(current.app)) || (current.title && isBlockedTarget(current.title))) {
    return {
      ok: false,
      blocked: true,
      error: 'Blocked for safety: protected password/banking window.',
    };
  }
  if (current.elevated) {
    return {
      ok: false,
      elevated: true,
      error: 'This window is running as Administrator; Mochi cannot control elevated windows.',
    };
  }
  if (prev?.hwnd && current.hwnd && prev.hwnd !== current.hwnd) {
    return {
      ok: false,
      stale: true,
      error: 'Window changed since last snapshot — inspect again first.',
    };
  }

  if (!isNumericTarget && typeof target === 'string') {
    const q = target.trim().toLowerCase();
    const exact = q ? current.elements.find((e) => e.name.trim().toLowerCase() === q) : undefined;
    if (!exact && q) {
      const matches = current.elements.filter((e) => e.name.toLowerCase().includes(q));
      if (matches.length > 1) {
        for (const m of matches.slice(0, 3)) {
          emitOverlay({
            kind: 'ring',
            x: m.x,
            y: m.y,
            width: m.width,
            height: m.height,
            stepNumber: matches.indexOf(m) + 1,
            label: `#${m.id} ${m.name}`,
            durationMs: 3500,
          });
        }
        emitOverlay({
          kind: 'choices',
          choices: matches.slice(0, 5).map((m) => ({ id: m.id, label: m.name })),
          durationMs: 6000,
        });
        return {
          ok: false,
          ambiguous: true,
          matches: matches.slice(0, 5).map((m) => ({ id: m.id, name: m.name })),
          error: 'Multiple controls match — pick one by ID.',
        };
      }
    }
  }

  const el = prevEl
    ? current.elements.find((e) => e.id === prevEl.id && e.name === prevEl.name) ??
      findBestUiElement(current.elements, prevEl.name)
    : findBestUiElement(current.elements, target);

  if (!el) {
    if (prevEl) {
      return { ok: false, stale: true, error: 'Window changed since last snapshot — inspect again first.' };
    }
    return {
      ok: false,
      error: `Could not find "${target}" in ${current.app || 'the active window'}.`,
    };
  }

  if (prevEl && (Math.abs(el.x - prevEl.x) > 30 || Math.abs(el.y - prevEl.y) > 30)) {
    return { ok: false, stale: true, error: 'Window changed since last snapshot — inspect again first.' };
  }

  // Inspecting takes a moment, so look again right before touching anything.
  if (isKillSwitchActive()) return { ok: false, blocked: true, error: 'Kill switch is active — action cancelled.' };

  emitOverlay({
    kind: 'cursor',
    x: el.x,
    y: el.y,
    cursorState: 'click',
    label: el.name,
    durationMs: 2600,
  });
  emitOverlay({
    kind: 'ring',
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    label: el.name,
    durationMs: 2500,
  });

  const verifyChanged = async () => {
    const after = await inspect().catch(() => null);
    return verifyActionOutcome(current, after, el.name).verified;
  };

  // Prefer pointer-free UIA InvokePattern so we don't hijack the user's real mouse cursor
  if (!deps?.adapter && process.platform === 'win32') {
    const invoked = await runUiaCommand(`invoke ${el.id}`);
    if (invoked.ok && invoked.pointerFree) {
      return {
        ok: true,
        verified: await verifyChanged(),
        element: el,
        message: `Activated "${el.name}" in ${current.app || 'active window'} (without moving your mouse).`,
      };
    }
  }

  const adapter = deps?.adapter ?? createPlatformAdapter();
  await adapter.click(el.x, el.y);
  return {
    ok: true,
    verified: await verifyChanged(),
    element: el,
    message: `Clicked "${el.name}" in ${current.app || 'active window'}.`,
  };
}
