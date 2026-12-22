import type { ExecutionLayer } from './types.ts';

export const DEFAULT_PRIMARY_MODEL = 'qwen3:14b';
export const DEFAULT_VLM_MODEL = 'gemma4:12b';

export interface ExecutionStrategyInput {
  hasDedicatedApi?: boolean;
  hasUiaElement?: boolean;
  hasKnownShortcut?: boolean;
  isVisualOrCanvasQuestion?: boolean;
  allowPhysicalInput?: boolean;
  isAmbiguousOrRisky?: boolean;
}

export interface ExecutionStrategyResult {
  layer: ExecutionLayer;
  priority: 1 | 2 | 3 | 4 | 5 | 6;
  reason: string;
}

/**
 * 6-level app-specific execution hierarchy:
 * 1) Dedicated API (Calendar/Gmail/Files/Playwright DOM)
 * 2) UI Automation (InvokePattern/ValuePattern/SelectionPattern/TogglePattern)
 * 3) Known keyboard shortcuts
 * 4) Windows OCR / on-demand VLM
 * 5) Physical mouse/keyboard
 * 6) Ask user
 */
export function selectExecutionStrategy(input: ExecutionStrategyInput): ExecutionStrategyResult {
  if (input.isAmbiguousOrRisky) {
    return { layer: 'ask_user', priority: 6, reason: 'Target is ambiguous or high-risk; ask user first.' };
  }
  if (input.hasDedicatedApi) {
    return { layer: 'dedicated_api', priority: 1, reason: 'Dedicated API/DOM connector available.' };
  }
  if (input.hasUiaElement) {
    return { layer: 'ui_automation', priority: 2, reason: 'Native UI Automation control pattern available.' };
  }
  if (input.hasKnownShortcut) {
    return { layer: 'keyboard_shortcut', priority: 3, reason: 'Known deterministic keyboard shortcut available.' };
  }
  if (input.isVisualOrCanvasQuestion) {
    return { layer: 'ocr_vlm', priority: 4, reason: 'Visual/canvas/OCR inspection needed.' };
  }
  if (input.allowPhysicalInput) {
    return { layer: 'physical_input', priority: 5, reason: 'Fallback to physical mouse/keyboard input.' };
  }
  return { layer: 'ask_user', priority: 6, reason: 'No safe automated path available; ask user.' };
}

export interface VlmAnalyzeParams {
  ollamaUrl: string;
  question: string;
  imageBase64: string;
  vlmModel?: string;
  primaryModel?: string;
  explicitUserRequest: boolean;
  fetchFn?: typeof fetch;
}

export interface VlmAnalyzeResult {
  ok: boolean;
  answer: string;
  modelUsed?: string;
  restoredPrimaryModel?: boolean;
  latencyWarning: string;
  durationMs: number;
  error?: string;
}

/**
 * On-demand VLM hook via local Ollama (`gemma4:12b`).
 * Strictly opt-in: only runs when the user explicitly asks a visual/layout question.
 * Always attempts to restore `qwen3:14b` afterwards. Zero cloud calls.
 */
export async function analyzeWithOnDemandVlm(params: VlmAnalyzeParams): Promise<VlmAnalyzeResult> {
  const t0 = performance.now();
  const vlmModel = params.vlmModel ?? DEFAULT_VLM_MODEL;
  const primaryModel = params.primaryModel ?? DEFAULT_PRIMARY_MODEL;
  const latencyWarning = `Swapping to ${vlmModel} temporarily may add 5-20s latency; ${primaryModel} will be restored afterwards.`;

  if (!params.explicitUserRequest) {
    return {
      ok: false,
      answer: '',
      latencyWarning,
      durationMs: Math.round(performance.now() - t0),
      error: 'On-demand VLM only runs on explicit visual/layout questions.',
    };
  }

  const doFetch = params.fetchFn ?? fetch;
  const base = params.ollamaUrl.replace(/\/+$/, '');
  let result: VlmAnalyzeResult;

  try {
    const res = await doFetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: vlmModel,
        prompt: params.question,
        images: [params.imageBase64],
        stream: false,
        keep_alive: '30s',
      }),
    });
    if (!res.ok) {
      result = {
        ok: false,
        answer: '',
        modelUsed: vlmModel,
        restoredPrimaryModel: false,
        latencyWarning,
        durationMs: Math.max(1, Math.round(performance.now() - t0)),
        error: `Ollama VLM request failed (${res.status}).`,
      };
    } else {
      const data = (await res.json()) as { response?: string };
      result = {
        ok: true,
        answer: (data.response ?? '').trim(),
        modelUsed: vlmModel,
        restoredPrimaryModel: false,
        latencyWarning,
        durationMs: Math.max(1, Math.round(performance.now() - t0)),
      };
    }
  } catch (err) {
    result = {
      ok: false,
      answer: '',
      modelUsed: vlmModel,
      restoredPrimaryModel: false,
      latencyWarning,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      error: err instanceof Error ? err.message : 'VLM analysis failed.',
    };
  }

  // Warm primary model back up in VRAM (best-effort)
  try {
    const restoreRes = await doFetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: primaryModel,
        prompt: '',
        stream: false,
        keep_alive: '30m',
      }),
    });
    result.restoredPrimaryModel = restoreRes.ok;
  } catch {
    result.restoredPrimaryModel = false;
  }

  return result;
}
