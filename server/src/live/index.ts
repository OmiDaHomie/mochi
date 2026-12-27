export * from './types.ts';
export * from './awareness.ts';
export * from './workingMemory.ts';
export * from './controller.ts';
export * from './verifier.ts';

import { ScreenAwarenessService } from './awareness.ts';
import { LiveController } from './controller.ts';
import { WorkingMemoryStore } from './workingMemory.ts';

export interface LiveRuntime {
  awareness: ScreenAwarenessService;
  memory: WorkingMemoryStore;
  controller: LiveController;
  handsFreeVoice: boolean;
  lastSpokenReplyAt: number;
  activeTtsCancel: (() => void) | null;
}

export function createLiveRuntime(): LiveRuntime {
  return {
    awareness: new ScreenAwarenessService(),
    memory: new WorkingMemoryStore(),
    controller: new LiveController(),
    handsFreeVoice: false,
    lastSpokenReplyAt: 0,
    activeTtsCancel: null,
  };
}

let sharedRuntime: LiveRuntime | null = null;

export function getLiveRuntime(): LiveRuntime {
  if (!sharedRuntime) sharedRuntime = createLiveRuntime();
  return sharedRuntime;
}

/** Decide whether a reply should be visual-only or also spoken briefly. */
export function selectReplyChannel(
  prompt: string,
  hasOverlayHighlight: boolean,
): { speak: boolean; shortSpokenText?: string } {
  const lower = prompt.trim().toLowerCase();
  if (hasOverlayHighlight && /^(?:where(?:'s| is)|show me|point to|highlight)\b/.test(lower)) {
    return { speak: true, shortSpokenText: 'Right here.' };
  }
  if (/^(?:stop|wait|cancel|quiet|mute)\b/.test(lower)) {
    return { speak: false };
  }
  return { speak: true };
}
