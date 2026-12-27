import type { ServerResponse } from 'node:http';
import type { GhostCursorState, InteractionMode, StepChecklistItem } from '../live/types.ts';

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LiveConfig {
  displayIndex: number;
  displayBounds?: DisplayBounds;
  controlMode: InteractionMode;
}

export interface OverlayEvent {
  kind:
    | 'ring'
    | 'note'
    | 'cursor'
    | 'arrow'
    | 'subtitle'
    | 'checklist'
    | 'choices'
    | 'guide_step'
    | 'suspended'
    | 'clear'
    | 'live_mode'
    | 'config'
    /** The emergency stop went on or off. */
    | 'kill'
    /** Something to tell the person: a reminder, a calendar clash. */
    | 'notify';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  width?: number;
  height?: number;
  label?: string;
  durationMs?: number;
  active?: boolean;
  displayIndex?: number;
  displayBounds?: DisplayBounds;
  controlMode?: InteractionMode;
  cursorState?: GhostCursorState;
  stepNumber?: number;
  steps?: StepChecklistItem[];
  choices?: Array<{ id: number; label: string }>;
  subtitle?: string;
  suspended?: boolean;
  reason?: string;
  title?: string;
  message?: string;
}

const VALID_MODES = new Set<InteractionMode>(['observe', 'guide', 'assist', 'act']);

const subscribers = new Set<ServerResponse>();
let liveModeActive = false;
let liveConfig: LiveConfig = { displayIndex: 0, controlMode: 'assist' };

export function getLiveConfig(): LiveConfig {
  return { ...liveConfig };
}

export function updateLiveConfig(patch: Partial<LiveConfig>): LiveConfig {
  const nextMode =
    patch.controlMode && VALID_MODES.has(patch.controlMode) ? patch.controlMode : liveConfig.controlMode;
  liveConfig = {
    displayIndex:
      typeof patch.displayIndex === 'number' && patch.displayIndex >= 0
        ? Math.floor(patch.displayIndex)
        : liveConfig.displayIndex,
    ...(patch.displayBounds
      ? { displayBounds: patch.displayBounds }
      : liveConfig.displayBounds
        ? { displayBounds: liveConfig.displayBounds }
        : {}),
    controlMode: nextMode,
  };
  return getLiveConfig();
}

export function getLiveMode(): boolean {
  return liveModeActive;
}

export function setLiveMode(active: boolean): boolean {
  liveModeActive = active;
  return liveModeActive;
}

export function emitOverlay(event: OverlayEvent): void {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of subscribers) {
    if (res.writableEnded || res.destroyed) {
      subscribers.delete(res);
      continue;
    }
    try {
      res.write(payload);
    } catch {
      subscribers.delete(res);
    }
  }
}

export function subscribeOverlay(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  subscribers.add(res);

  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(timer);
      subscribers.delete(res);
      return;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(timer);
      subscribers.delete(res);
    }
  }, 20_000);
  timer.unref();

  res.on('close', () => {
    clearInterval(timer);
    subscribers.delete(res);
  });
}

export function overlaySubscriberCount(): number {
  return subscribers.size;
}
