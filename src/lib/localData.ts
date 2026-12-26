import { get, set } from 'idb-keyval';
import { BRAND } from '../brand';
import type { NotebookEntry } from '../components/LiveCards';
import type { ChatThread } from '../types';
import { INITIAL_JAPAN_THREAD } from './demoData';

export interface LocalTaskItem {
  id: string;
  label: string;
  done: boolean;
}

export const TASKS_STORAGE_KEY = 'muse-local:tasks:v1';
export const NOTEBOOK_STORAGE_KEY = 'muse-local:notebook:v1';
export const SERVER_THREADS_KEY = 'muse-local:server-threads:v1';

export function loadServerThreadMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SERVER_THREADS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
    return {};
  } catch {
    return {};
  }
}

export function saveServerThreadMap(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(SERVER_THREADS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export const IS_DEMO_MODE =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';

export const DEMO_TASKS: LocalTaskItem[] = [
  { id: 't1', label: 'Export Kyoto Day 1 map pins offline', done: true },
  { id: 't2', label: 'Review 12 December photos in /storage/photos/', done: false },
  { id: 't3', label: 'Reserve Nishiki Market food tour', done: false },
];

export const DEMO_NOTEBOOK: NotebookEntry[] = [
  {
    id: 'n1',
    title: 'December Japan Trip Draft',
    summary:
      'Tokyo → Hakone → Kyoto. 12 local photos matched with EXIF timestamps around Kiyomizu-dera and Nishiki Market.',
    cardType: 'timeline',
    savedAt: Date.now() - 3600_000,
  },
];

export const INITIAL_TASKS: LocalTaskItem[] = IS_DEMO_MODE ? DEMO_TASKS : [];
export const INITIAL_NOTEBOOK: NotebookEntry[] = IS_DEMO_MODE ? DEMO_NOTEBOOK : [];

export async function loadPersistedList<T>(key: string, fallback: T[]): Promise<T[]> {
  try {
    const stored = await get<T[]>(key);
    if (Array.isArray(stored) && stored.length > 0) return stored;
  } catch {
    // Fall through to localStorage
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as T[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Ignore
  }
  return fallback;
}

export async function savePersistedList<T>(key: string, list: T[]): Promise<void> {
  try {
    window.localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore
  }
  try {
    await set(key, list);
  } catch {
    // Ignore
  }
}

export const CLEAN_INITIAL_THREAD: ChatThread = {
  id: 'thread-welcome',
  title: 'New Chat',
  updatedAt: Date.now(),
  messages: [
    {
      id: 'msg-welcome',
      role: 'assistant',
      content: `Hi! I'm ${BRAND.name}, running locally on your PC. Ask me anything or try a quick command like "what time is it" or "open Chrome".`,
      timestamp: Date.now(),
      chips: ['What time is it', 'System info', 'Take a screenshot'],
    },
  ],
};

export const START_THREAD = IS_DEMO_MODE ? INITIAL_JAPAN_THREAD : CLEAN_INITIAL_THREAD;
