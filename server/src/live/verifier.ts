import type { InspectWindowResult, UiElement } from '../pc/uiAutomation.ts';

export interface ScoredElement {
  element: UiElement;
  score: number;
  reasons: string[];
}

export interface ExtendedUiElement extends UiElement {
  selected?: boolean;
  parent?: string;
  surroundingLabel?: string;
}

const CONSEQUENTIAL_ACTION_RE =
  /\b(?:send|submit|delete|remove|pay|buy|purchase|checkout|uninstall|confirm order|publish|post|transfer|empty recycle)\b/i;

export function isConsequentialAction(label: string): boolean {
  return CONSEQUENTIAL_ACTION_RE.test(label);
}

/**
 * Multi-signal element scorer: role, parent container, enabled state,
 * visibility (positive dimensions), selection state, surrounding label, and name match.
 */
export function scoreUiElement(el: ExtendedUiElement, query: string): ScoredElement {
  const q = query.trim().toLowerCase();
  const name = el.name.trim().toLowerCase();
  const role = el.role.trim().toLowerCase();
  const parent = (el.parent ?? '').trim().toLowerCase();
  const surrounding = (el.surroundingLabel ?? '').trim().toLowerCase();
  const reasons: string[] = [];
  let score = 0;

  if (!q) return { element: el, score: -100, reasons: ['empty_query'] };

  if (/^\d+$/.test(q) && el.id === Number(q)) {
    return { element: el, score: 1000, reasons: ['exact_id'] };
  }

  if (name === q) {
    score += 120;
    reasons.push('exact_name');
  } else if (name.startsWith(q)) {
    score += 75;
    reasons.push('prefix_name');
  } else if (name.includes(q)) {
    score += 45;
    reasons.push('substring_name');
  } else if (surrounding && surrounding.includes(q)) {
    score += 30;
    reasons.push('surrounding_label');
  } else if (parent && parent.includes(q)) {
    score += 15;
    reasons.push('parent_container');
  } else {
    return { element: el, score: 0, reasons: ['no_match'] };
  }

  // Enabled & visible bonuses/penalties
  if (el.enabled) {
    score += 20;
    reasons.push('enabled');
  } else {
    score -= 40;
    reasons.push('disabled');
  }
  if (el.width > 0 && el.height > 0) {
    score += 10;
    reasons.push('visible');
  } else {
    score -= 50;
    reasons.push('hidden');
  }

  // Interactive role preference
  if (['button', 'menuitem', 'hyperlink', 'tabitem', 'checkbox', 'combobox', 'edit'].includes(role)) {
    score += 12;
    reasons.push('interactive_role');
  }

  // Current selection bonus when disambiguating
  if (el.selected) {
    score += 5;
    reasons.push('selected');
  }

  return { element: el, score, reasons };
}

export function rankUiElements(
  elements: ExtendedUiElement[],
  query: string,
): { best: ScoredElement | null; ambiguous: boolean; candidates: ScoredElement[] } {
  const scored = elements
    .map((e) => scoreUiElement(e, query))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { best: null, ambiguous: false, candidates: [] };
  }
  if (scored.length === 1) {
    return { best: scored[0], ambiguous: false, candidates: scored };
  }
  const gap = scored[0].score - scored[1].score;
  const exactWinner = scored[0].reasons.includes('exact_id') || scored[0].reasons.includes('exact_name');
  const ambiguous = !exactWinner && gap <= 12;
  return { best: scored[0], ambiguous, candidates: scored.slice(0, 5) };
}

export interface VerificationResult {
  verified: boolean;
  reason: string;
  changedHwnd: boolean;
  changedTitle: boolean;
  changedElements: boolean;
  toggleFlipped: boolean;
  dialogDismissed: boolean;
}

export function verifyActionOutcome(
  before: InspectWindowResult | null,
  after: InspectWindowResult | null,
  expectedTarget?: string,
): VerificationResult {
  if (!before || !after) {
    return {
      verified: false,
      reason: 'Missing before/after snapshot for verification.',
      changedHwnd: false,
      changedTitle: false,
      changedElements: false,
      toggleFlipped: false,
      dialogDismissed: false,
    };
  }
  const changedHwnd = Boolean(before.hwnd && after.hwnd && before.hwnd !== after.hwnd);
  const changedTitle = before.title !== after.title;
  const changedElements = before.elements.length !== after.elements.length;

  let toggleFlipped = false;
  if (expectedTarget) {
    const q = expectedTarget.toLowerCase();
    const bEl = before.elements.find((e) => e.name.toLowerCase().includes(q));
    const aEl = after.elements.find((e) => e.name.toLowerCase().includes(q));
    if (bEl && aEl && bEl.value !== aEl.value) {
      toggleFlipped = true;
    }
  }

  const dialogDismissed =
    /\b(?:confirm|dialog|alert|save as|open file|warning)\b/i.test(before.title ?? '') && changedTitle;

  const verified = changedHwnd || changedTitle || changedElements || toggleFlipped || dialogDismissed;
  const reasons: string[] = [];
  if (changedHwnd) reasons.push('window changed');
  if (changedTitle) reasons.push('title changed');
  if (changedElements) reasons.push('controls updated');
  if (toggleFlipped) reasons.push('value/state updated');
  if (dialogDismissed) reasons.push('dialog dismissed');

  return {
    verified,
    reason: verified ? `Verified: ${reasons.join(', ')}.` : 'No observable UI change detected.',
    changedHwnd,
    changedTitle,
    changedElements,
    toggleFlipped,
    dialogDismissed,
  };
}

export function planSafeCorrection(params: {
  actionLabel: string;
  attempt: number;
  hasAlternative: boolean;
}): { strategy: 'retry_alternative' | 'ask_user'; reason: string } {
  if (isConsequentialAction(params.actionLabel)) {
    return {
      strategy: 'ask_user',
      reason: `"${params.actionLabel}" is consequential (send/submit/delete/pay) — never retried automatically.`,
    };
  }
  if (params.attempt < 1 && params.hasAlternative) {
    return {
      strategy: 'retry_alternative',
      reason: 'Trying one safe alternative path before asking the user.',
    };
  }
  return {
    strategy: 'ask_user',
    reason: 'Automatic verification failed; asking the user how to proceed.',
  };
}
