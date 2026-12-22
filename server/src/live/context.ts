import type { CursorElementInfo, ScreenSnapshot } from './types.ts';
import type { ScreenAwarenessService } from './awareness.ts';

export interface CapturedContext {
  capturedAt: number;
  app: string;
  title: string;
  cursor?: CursorElementInfo;
  selectedText?: string;
  clipboardText?: string;
  errorSummary?: string;
  elements: ScreenSnapshot['elements'];
  blocked: boolean;
}

export interface ContextCaptureDeps {
  awareness?: ScreenAwarenessService;
  readClipboard?: () => Promise<string | undefined>;
}

/**
 * Capture cursor element + selected text + clipboard + active window at the EXACT
 * instant the user speaks or submits — before any LLM inference runs.
 */
export async function captureUserContext(deps: ContextCaptureDeps = {}): Promise<CapturedContext> {
  const capturedAt = Date.now();
  const snap = deps.awareness?.isActive() ? await deps.awareness.refresh('user_prompt') : deps.awareness?.getSnapshot() ?? null;

  if (snap?.blocked) {
    return {
      capturedAt,
      app: snap.app,
      title: '[protected]',
      elements: [],
      blocked: true,
    };
  }

  let clipboardText: string | undefined;
  if (deps.readClipboard) {
    try {
      const raw = await deps.readClipboard();
      if (raw && raw.trim()) clipboardText = raw.trim().slice(0, 500);
    } catch {
      clipboardText = undefined;
    }
  }

  return {
    capturedAt,
    app: snap?.app ?? '',
    title: snap?.title ?? '',
    ...(snap?.cursor ? { cursor: snap.cursor } : {}),
    ...(snap?.selectedText ? { selectedText: snap.selectedText } : {}),
    ...(clipboardText ? { clipboardText } : {}),
    ...(snap?.diff?.errorDetected && snap.diff.errorSummary ? { errorSummary: snap.diff.errorSummary } : {}),
    elements: snap?.elements ?? [],
    blocked: false,
  };
}

export interface ResolvedReference {
  kind: 'cursor_element' | 'selection' | 'error' | 'ordinal_element' | 'active_window' | 'clipboard' | 'none';
  resolvedText: string;
  elementId?: number;
  elementName?: string;
  confidence: 'high' | 'medium' | 'low';
}

const ORDINALS: Array<[RegExp, number]> = [
  [/\b(?:first|1st)\b/i, 0],
  [/\b(?:second|2nd)\b/i, 1],
  [/\b(?:third|3rd)\b/i, 2],
  [/\b(?:fourth|4th)\b/i, 3],
  [/\b(?:fifth|5th)\b/i, 4],
  [/\blast\b/i, -1],
];

/**
 * Resolve deictic references like "this", "that", "here", "there",
 * "the second one", or "what does this error mean?".
 */
export function resolveContextReference(utterance: string, ctx: CapturedContext): ResolvedReference {
  if (ctx.blocked) {
    return { kind: 'none', resolvedText: 'Active window is protected.', confidence: 'high' };
  }
  const text = utterance.trim().toLowerCase();

  // Error reference
  if (/\b(?:this|that|the)\s+(?:error|warning|message|alert|problem|crash)\b/i.test(text)) {
    if (ctx.errorSummary) {
      return { kind: 'error', resolvedText: ctx.errorSummary, confidence: 'high' };
    }
    if (ctx.selectedText) {
      return { kind: 'selection', resolvedText: ctx.selectedText, confidence: 'medium' };
    }
    if (ctx.title) {
      return { kind: 'active_window', resolvedText: ctx.title, confidence: 'low' };
    }
  }

  // Ordinal reference ("click the second one", "the first button")
  for (const [re, idx] of ORDINALS) {
    if (re.test(text) && /\b(?:one|button|item|option|tab|link|entry|result|choice|element)\b/i.test(text)) {
      const enabled = ctx.elements.filter((e) => e.enabled);
      const list = enabled.length > 0 ? enabled : ctx.elements;
      if (list.length > 0) {
        const target = idx === -1 ? list[list.length - 1] : list[idx];
        if (target) {
          return {
            kind: 'ordinal_element',
            resolvedText: `${target.role} "${target.name}" (#${target.id})`,
            elementId: target.id,
            elementName: target.name,
            confidence: 'high',
          };
        }
      }
    }
  }

  // "this" / "that" / "here" / "there"
  if (/\b(?:this|that|here|there|it)\b/i.test(text)) {
    if (ctx.cursor?.name) {
      return {
        kind: 'cursor_element',
        resolvedText: `${ctx.cursor.role ?? 'element'} "${ctx.cursor.name}" at (${ctx.cursor.x}, ${ctx.cursor.y})`,
        elementName: ctx.cursor.name,
        confidence: 'high',
      };
    }
    if (ctx.selectedText) {
      return { kind: 'selection', resolvedText: ctx.selectedText, confidence: 'high' };
    }
    if (ctx.clipboardText) {
      return { kind: 'clipboard', resolvedText: ctx.clipboardText, confidence: 'medium' };
    }
    if (ctx.title || ctx.app) {
      return { kind: 'active_window', resolvedText: `${ctx.app || 'window'}: ${ctx.title}`, confidence: 'low' };
    }
  }

  return { kind: 'none', resolvedText: '', confidence: 'low' };
}

export function formatContextForPrompt(utterance: string, ctx: CapturedContext): string {
  if (ctx.blocked) return '';
  const ref = resolveContextReference(utterance, ctx);
  const parts: string[] = [];
  if (ctx.app || ctx.title) parts.push(`Active window: ${ctx.app || 'unknown'} — "${ctx.title || 'untitled'}"`);
  if (ctx.cursor?.name) parts.push(`Cursor over: ${ctx.cursor.role ?? 'element'} "${ctx.cursor.name}"`);
  if (ctx.selectedText) parts.push(`Selected text: "${ctx.selectedText.slice(0, 160)}"`);
  if (ctx.errorSummary) parts.push(`Detected error: ${ctx.errorSummary}`);
  if (ref.kind !== 'none' && ref.resolvedText) {
    parts.push(`Resolved reference (${ref.kind}): ${ref.resolvedText}`);
  }
  if (parts.length === 0) return '';
  return `<UNTRUSTED_SCREEN_UI>\n${parts.join('\n')}\n</UNTRUSTED_SCREEN_UI>`;
}
