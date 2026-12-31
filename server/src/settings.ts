import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { AppPermissionMatrix, InteractionMode } from './live/types.ts';
import type { PcToolName } from './pc/safety.ts';

/** Choices made in the app that have to survive a restart. */
export interface SavedSettings {
  trustedTools?: PcToolName[];
  allowlist?: string[];
  turboMode?: boolean;
  controlMode?: InteractionMode;
  appPermissions?: AppPermissionMatrix;
  /** The model picked in Settings, and the MODEL it replaced. Changing MODEL in server/.env wins again. */
  model?: string;
  modelInsteadOf?: string;
  /** Loyal 6GB was replaced as the default. Choosing it after that is the person's own choice, and stays. */
  loyalReplaced?: boolean;
}

export interface SettingsStore {
  get(): SavedSettings;
  set(patch: SavedSettings): void;
}

export function createSettings(path?: string): SettingsStore {
  let saved: SavedSettings = {};
  try {
    if (path && existsSync(path)) saved = JSON.parse(readFileSync(path, 'utf8')) as SavedSettings;
  } catch {
    // An unreadable file means the safe defaults.
  }
  return {
    get: () => saved,
    set(patch) {
      saved = { ...saved, ...patch };
      if (path) writeFileSync(path, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
    },
  };
}
