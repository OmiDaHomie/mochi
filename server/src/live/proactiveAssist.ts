import type { AppPermissionMatrix, InteractionMode, ProactivityLevel, ScreenSnapshot } from './types.ts';
import { getAppPermission } from '../pc/safety.ts';

export interface ProactiveSuggestion {
  shouldSuggest: boolean;
  kind?: 'error_help' | 'dialog_help' | 'none';
  message?: string;
  reason: string;
}

/**
 * Optional proactivity slider evaluator (`off` | `on_ask` | `suggestions` | `active`).
 * Strictly limited to permitted apps; never fires when locked, blocked, or in `off`/`on_ask` mode.
 */
export function evaluateProactiveSuggestion(params: {
  level: ProactivityLevel;
  mode: InteractionMode;
  snapshot: ScreenSnapshot | null;
  matrix?: AppPermissionMatrix;
  locked?: boolean;
}): ProactiveSuggestion {
  if (params.locked) {
    return { shouldSuggest: false, reason: 'Screen is locked.' };
  }
  if (params.level === 'off' || params.level === 'on_ask') {
    return { shouldSuggest: false, reason: `Proactivity is set to "${params.level}".` };
  }
  const snap = params.snapshot;
  if (!snap || snap.blocked) {
    return { shouldSuggest: false, reason: 'No permitted screen snapshot available.' };
  }

  const observePerm = getAppPermission(snap.app, 'observe', params.matrix);
  if (observePerm === 'blocked') {
    return { shouldSuggest: false, reason: `App "${snap.app}" is blocked by permissions.` };
  }

  if (snap.diff?.errorDetected) {
    return {
      shouldSuggest: true,
      kind: 'error_help',
      message: snap.diff.errorSummary
        ? `Spotted an error: "${snap.diff.errorSummary}". Want me to explain it?`
        : 'Spotted an error on screen. Want me to explain it?',
      reason: 'Error detected in permitted app.',
    };
  }

  if (params.level === 'active' && snap.diff?.newDialog) {
    return {
      shouldSuggest: true,
      kind: 'dialog_help',
      message: `New dialog "${snap.title}" opened. Want help with it?`,
      reason: 'Active proactivity detected a new dialog in permitted app.',
    };
  }

  return { shouldSuggest: false, kind: 'none', reason: 'No actionable event detected.' };
}
