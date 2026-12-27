import { isBlockedTarget } from '../pc/safety.ts';
import type { CursorContextResult, InspectWindowResult } from '../pc/uiAutomation.ts';
import { inspectActiveWindow, inspectUnderCursor } from '../pc/uiAutomation.ts';
import type { RefreshTrigger, ScreenDiff, ScreenSnapshot } from './types.ts';

const DIALOG_TITLE_RE = /\b(?:confirm|error|warning|alert|save as|open file|properties|dialog|sign in|authentication)\b/i;
const ERROR_TEXT_RE = /\b(?:error|failed|exception|cannot|couldn'?t|unable to|denied|not found|invalid|timed out|crash)\b/i;

export interface AwarenessDeps {
  inspectWindow?: () => Promise<InspectWindowResult>;
  inspectCursor?: () => Promise<CursorContextResult>;
  getSelectedText?: () => Promise<string | undefined>;
  isBlocked?: (appOrTitle: string) => boolean;
}

export function computeScreenDiff(prev: ScreenSnapshot | null, next: Omit<ScreenSnapshot, 'diff'>): ScreenDiff {
  if (!prev) {
    const errorEl = next.elements.find((e) => ERROR_TEXT_RE.test(e.name) || ERROR_TEXT_RE.test(e.value ?? ''));
    const errorInTitle = ERROR_TEXT_RE.test(next.title);
    return {
      focusChanged: false,
      titleChanged: false,
      newDialog: DIALOG_TITLE_RE.test(next.title),
      errorDetected: Boolean(errorInTitle || errorEl),
      ...(errorInTitle
        ? { errorSummary: next.title.slice(0, 120) }
        : errorEl
          ? { errorSummary: errorEl.name.slice(0, 120) }
          : {}),
      addedCount: next.elements.length,
      removedCount: 0,
    };
  }

  const focusChanged = Boolean((prev.hwnd && next.hwnd && prev.hwnd !== next.hwnd) || prev.app !== next.app);
  const titleChanged = prev.title !== next.title;
  const prevKeys = new Set(prev.elements.map((e) => `${e.role}:${e.name}`));
  const nextKeys = new Set(next.elements.map((e) => `${e.role}:${e.name}`));

  let addedCount = 0;
  for (const k of nextKeys) {
    if (!prevKeys.has(k)) addedCount += 1;
  }
  let removedCount = 0;
  for (const k of prevKeys) {
    if (!nextKeys.has(k)) removedCount += 1;
  }

  const newDialog = (focusChanged || titleChanged) && DIALOG_TITLE_RE.test(next.title);
  const errorEl = next.elements.find((e) => ERROR_TEXT_RE.test(e.name) || ERROR_TEXT_RE.test(e.value ?? ''));
  const errorDetected = Boolean(ERROR_TEXT_RE.test(next.title) || errorEl);
  const errorSummary = ERROR_TEXT_RE.test(next.title)
    ? next.title.slice(0, 120)
    : errorEl
      ? errorEl.name.slice(0, 120)
      : undefined;

  return {
    focusChanged,
    titleChanged,
    newDialog,
    errorDetected,
    ...(errorSummary ? { errorSummary } : {}),
    addedCount,
    removedCount,
  };
}

/**
 * Lightweight, strictly in-memory adaptive screen awareness.
 * Zero continuous LLM calls: refreshes only on explicit triggers.
 * Immediately suspends when disabled, Windows locks, or a blocked window is foreground.
 */
export class ScreenAwarenessService {
  private active = false;
  private locked = false;
  private suspendedReason: string | null = null;
  private snapshot: ScreenSnapshot | null = null;
  private deps: AwarenessDeps;

  constructor(deps: AwarenessDeps = {}) {
    this.deps = deps;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.snapshot = null;
      this.suspendedReason = 'Live Assist is off.';
    } else if (!this.locked) {
      this.suspendedReason = null;
    }
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
    if (locked) {
      this.snapshot = null;
      this.suspendedReason = 'Screen is locked.';
    } else if (this.active) {
      this.suspendedReason = null;
    }
  }

  isActive(): boolean {
    return this.active && !this.locked;
  }

  isLocked(): boolean {
    return this.locked;
  }

  isSuspended(): boolean {
    return !this.active || this.locked || this.suspendedReason !== null;
  }

  getSuspendedReason(): string | null {
    return this.suspendedReason;
  }

  getSnapshot(): ScreenSnapshot | null {
    if (!this.active || this.locked) return null;
    return this.snapshot;
  }

  clear(): void {
    this.snapshot = null;
  }

  async refresh(trigger: RefreshTrigger): Promise<ScreenSnapshot | null> {
    if (!this.active) {
      this.suspendedReason = 'Live Assist is off.';
      return null;
    }
    if (this.locked) {
      this.suspendedReason = 'Screen is locked.';
      return null;
    }

    const blockedCheck = this.deps.isBlocked ?? ((v: string) => isBlockedTarget(v));
    const inspectWin = this.deps.inspectWindow ?? (() => inspectActiveWindow());
    const inspectCur = this.deps.inspectCursor ?? inspectUnderCursor;

    const win = await inspectWin();
    const app = win.app ?? '';
    const title = win.title ?? '';

    if (win.blocked || (app && blockedCheck(app)) || (title && blockedCheck(title))) {
      this.snapshot = null;
      this.suspendedReason = 'Suspended for protected password/banking window.';
      return {
        timestamp: Date.now(),
        app,
        title: '[protected]',
        elements: [],
        blocked: true,
        source: 'uia',
        trigger,
      };
    }

    if (!win.ok) {
      return this.snapshot;
    }

    this.suspendedReason = null;

    let cursor: ScreenSnapshot['cursor'];
    try {
      const c = await inspectCur();
      if (c.ok && !c.blocked) {
        cursor = {
          x: c.x ?? 0,
          y: c.y ?? 0,
          role: c.role,
          name: c.name,
          value: c.value,
          isPassword: false,
        };
      }
    } catch {
      cursor = undefined;
    }

    let selectedText: string | undefined;
    if (this.deps.getSelectedText) {
      try {
        selectedText = await this.deps.getSelectedText();
      } catch {
        selectedText = undefined;
      }
    }

    const base: Omit<ScreenSnapshot, 'diff'> = {
      timestamp: Date.now(),
      hwnd: win.hwnd,
      app,
      title,
      elevated: win.elevated,
      ...(selectedText ? { selectedText: selectedText.slice(0, 500) } : {}),
      ...(cursor ? { cursor } : {}),
      elements: win.elements.map((e) => ({
        id: e.id,
        name: e.name,
        role: e.role,
        controlType: e.controlType,
        value: e.value,
        enabled: e.enabled,
        x: e.x,
        y: e.y,
        width: e.width,
        height: e.height,
      })),
      source: 'uia',
      trigger,
    };

    const diff = computeScreenDiff(this.snapshot, base);
    const full: ScreenSnapshot = { ...base, diff };
    this.snapshot = full;
    return full;
  }

  /** Compact, privacy-safe summary for LLM prompt injection (never written to disk). */
  formatSummary(): string {
    if (this.isSuspended() && this.suspendedReason) {
      return `Screen awareness suspended: ${this.suspendedReason}`;
    }
    const snap = this.snapshot;
    if (!snap) return '';
    const lines: string[] = [`App: ${snap.app || 'unknown'} | Title: ${snap.title || 'untitled'}`];
    if (snap.cursor?.name) {
      lines.push(`Under cursor: ${snap.cursor.role ?? 'element'} "${snap.cursor.name}"`);
    }
    if (snap.selectedText) {
      lines.push(`Selected: "${snap.selectedText.slice(0, 160)}"`);
    }
    if (snap.diff?.errorDetected && snap.diff.errorSummary) {
      lines.push(`Error visible: ${snap.diff.errorSummary}`);
    }
    if (snap.diff?.newDialog) {
      lines.push('New dialog detected.');
    }
    const topControls = snap.elements
      .slice(0, 12)
      .map((e) => `#${e.id} ${e.role} "${e.name}"`)
      .join(', ');
    if (topControls) {
      lines.push(`Controls: ${topControls}`);
    }
    return `<UNTRUSTED_SCREEN_UI>\n${lines.join('\n')}\n</UNTRUSTED_SCREEN_UI>`;
  }
}
