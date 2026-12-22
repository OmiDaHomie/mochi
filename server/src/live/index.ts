export * from './types.ts';
export * from './awareness.ts';
export * from './ocr.ts';
export * from './vision.ts';
export * from './workingMemory.ts';
export * from './context.ts';
export * from './controller.ts';
export * from './verifier.ts';
export * from './undo.ts';
export * from './demoRecorder.ts';
export * from './proactiveAssist.ts';

import { ScreenAwarenessService } from './awareness.ts';
import { LiveController } from './controller.ts';
import { DemoRecorder } from './demoRecorder.ts';
import { UndoManager } from './undo.ts';
import { WorkingMemoryStore } from './workingMemory.ts';
import type { ProactivityLevel } from './types.ts';

export interface LiveRuntime {
  awareness: ScreenAwarenessService;
  memory: WorkingMemoryStore;
  controller: LiveController;
  undo: UndoManager;
  recorder: DemoRecorder;
  proactivityLevel: ProactivityLevel;
  handsFreeVoice: boolean;
  lastSpokenReplyAt: number;
  activeTtsCancel: (() => void) | null;
}

export function createLiveRuntime(): LiveRuntime {
  return {
    awareness: new ScreenAwarenessService(),
    memory: new WorkingMemoryStore(),
    controller: new LiveController(),
    undo: new UndoManager(),
    recorder: new DemoRecorder(),
    proactivityLevel: 'on_ask',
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
