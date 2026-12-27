import { del, get, set } from 'idb-keyval';
import type { AppSettings, ChatThread } from '../types';
import { DEFAULT_SETTINGS, INITIAL_JAPAN_THREAD } from './demoData';

const SETTINGS_KEY = 'muse-local:settings:v2';
const LEGACY_SETTINGS_KEY = 'muse-local:settings:v1';
const THREADS_KEY = 'muse-local:threads:v1';

function readLocalFallback<T>(key: string): T | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocalFallback(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function removeLocalFallback(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

function migrateSettings(stored: Partial<AppSettings>): AppSettings {
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...stored };
  const hadLegacyDemoHost =
    typeof stored.host === 'string' && stored.host.includes('100.82.44.12');

  if (hadLegacyDemoHost) {
    merged.host = DEFAULT_SETTINGS.host;
    merged.useAgentServer = DEFAULT_SETTINGS.useAgentServer;
    if (!stored.agentServerUrl || stored.agentServerUrl.includes('100.82.44.12')) {
      merged.agentServerUrl = DEFAULT_SETTINGS.agentServerUrl;
    }
    if (stored.model === 'muse-glimmer:30b' || stored.model === 'gemma2:9b') {
      merged.model = DEFAULT_SETTINGS.model;
    }
  }
  if (!merged.agentServerUrl?.trim()) {
    merged.agentServerUrl = DEFAULT_SETTINGS.agentServerUrl;
  }
  if (typeof merged.imageGenEndpoint === 'string' && merged.imageGenEndpoint.includes('100.82.44.12')) {
    merged.imageGenEndpoint = DEFAULT_SETTINGS.imageGenEndpoint;
  }
  return merged;
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const stored = await get<Partial<AppSettings>>(SETTINGS_KEY);
    if (stored && typeof stored === 'object') {
      return migrateSettings(stored);
    }
  } catch {
    // Fall through to localStorage
  }

  const fallback = readLocalFallback<Partial<AppSettings>>(SETTINGS_KEY);
  if (fallback && typeof fallback === 'object') {
    return migrateSettings(fallback);
  }

  // One-time migration from v1 settings -> v2 forcing default 'kinako' flavour
  // while preserving host, agentServerUrl, deviceToken, model, and useAgentServer.
  let legacy: Partial<AppSettings> | null = null;
  try {
    const storedLegacy = await get<Partial<AppSettings>>(LEGACY_SETTINGS_KEY);
    if (storedLegacy && typeof storedLegacy === 'object') {
      legacy = storedLegacy;
    }
  } catch {
    // Fall through to localStorage
  }
  if (!legacy) {
    legacy = readLocalFallback<Partial<AppSettings>>(LEGACY_SETTINGS_KEY);
  }
  if (legacy && typeof legacy === 'object') {
    const migrated: AppSettings = {
      ...migrateSettings(legacy),
      flavour: 'kinako',
    };
    void saveSettings(migrated);
    return migrated;
  }

  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  writeLocalFallback(SETTINGS_KEY, settings);
  try {
    await set(SETTINGS_KEY, settings);
  } catch {
    // localStorage fallback already written
  }
}

function sanitizeThreads(raw: unknown): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is ChatThread => {
    if (!item || typeof item !== 'object') return false;
    const t = item as Partial<ChatThread>;
    return (
      typeof t.id === 'string' &&
      t.id.length > 0 &&
      typeof t.title === 'string' &&
      Array.isArray(t.messages)
    );
  });
}

const newest = (threads: ChatThread[]) => Math.max(0, ...threads.map((t) => t.updatedAt || 0));

export async function loadThreads(): Promise<ChatThread[]> {
  const fallback = sanitizeThreads(readLocalFallback<unknown>(THREADS_KEY));
  let stored: ChatThread[] = [];
  try {
    stored = sanitizeThreads(await get<unknown>(THREADS_KEY));
  } catch {
    // Use the fallback
  }
  // The fallback is only written when IndexedDB failed, so it can be the newer of the two.
  const best = newest(fallback) > newest(stored) ? fallback : stored;
  if (best.length > 0) return best;

  const isDemoMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('demo') === '1';
  return isDemoMode ? [INITIAL_JAPAN_THREAD] : [];
}

export async function saveThreads(threads: ChatThread[]): Promise<void> {
  try {
    await set(THREADS_KEY, threads);
    removeLocalFallback(THREADS_KEY);
  } catch {
    writeLocalFallback(THREADS_KEY, threads);
  }
}

export async function clearHistory(): Promise<void> {
  removeLocalFallback(THREADS_KEY);
  try {
    await del(THREADS_KEY);
  } catch {
    // Ignore IndexedDB error if unavailable
  }
}
