import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  FileText,
  Lightbulb,
  CheckSquare,
  LayoutGrid,
  Check,
  Sparkles,
  FolderOpen,
  Cpu,
  ShieldCheck,
  Calendar,
  Loader2,
  Sun,
  Plus,
  Trash2,
  Upload,
  Target,
  Bell,
  Activity,
  RefreshCw,
} from 'lucide-react';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  DockTab,
  HardwareStats,
  OllamaModel,
  QuickAction,
} from './types';
import { get, set } from 'idb-keyval';
import {
  DEFAULT_HARDWARE_STATS,
  DEFAULT_MODELS,
  DEFAULT_SETTINGS,
  INITIAL_JAPAN_THREAD,
} from './lib/demoData';
import { loadSettings, loadThreads, saveSettings, saveThreads } from './lib/storage';
import { streamChat, testConnection } from './lib/ollama';
import { generateImage, parseImaginePrompt } from './lib/imageGen';
import { parseMuseReply } from './lib/cardProtocol';
import {
  checkServerHealth,
  createGoal,
  createReminder,
  createServerTask,
  deleteGoal,
  deleteReminder,
  deleteServerThread,
  fetchActivity,
  fetchGoals,
  fetchProactiveFeed,
  fetchReminders,
  fetchServerArtifacts,
  fetchServerTasks,
  fetchServerThread,
  fetchServerThreads,
  resetServerKill,
  respondProactiveAction,
  respondToApproval,
  saveServerArtifact,
  speakLocalText,
  streamAgentChat,
  toggleGoalStep,
  triggerBriefing,
  triggerConflictScan,
  triggerServerKill,
  uploadDocument,
  type ActivityEntry,
  type ProactiveFeedItem,
  type ReminderRepeat,
  type ServerGoal,
  type ServerReminder,
} from './lib/agentClient';
import { buildSystemPrompt } from './lib/persona';
import { BRAND } from './brand';
import { ChatView } from './components/ChatView';
import { SettingsView } from './components/SettingsView';
import { SidebarDrawer } from './components/SidebarDrawer';
import { BottomDock } from './components/BottomDock';
import { NotesView } from './components/NotesView';
import { TasksView } from './components/TasksView';
import { CommandPalette } from './components/CommandPalette';
import { MuseAvatar, type MascotState } from './components/MuseAvatar';
import { LiveCards, type NotebookEntry } from './components/LiveCards';
import {
  apiCreateNote,
  apiCreateWorkspaceTask,
  apiDeleteNote,
  apiDeleteWorkspaceTask,
  apiListNotes,
  apiListRoutines,
  apiListWorkspaceTasks,
  apiPromoteNote,
  apiRunRoutine,
  apiUpdateNote,
  apiUpdateWorkspaceTask,
  type SavedRoutineItem,
  type WorkspaceNote,
  type WorkspaceTaskItem,
} from './lib/workspaceClient';

interface LocalTaskItem {
  id: string;
  label: string;
  done: boolean;
}

const TASKS_STORAGE_KEY = 'muse-local:tasks:v1';
const NOTEBOOK_STORAGE_KEY = 'muse-local:notebook:v1';
const SERVER_THREADS_KEY = 'muse-local:server-threads:v1';

function loadServerThreadMap(): Record<string, string> {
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

function saveServerThreadMap(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(SERVER_THREADS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

const IS_DEMO_MODE =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';

const DEMO_TASKS: LocalTaskItem[] = [
  { id: 't1', label: 'Export Kyoto Day 1 map pins offline', done: true },
  { id: 't2', label: 'Review 12 December photos in /storage/photos/', done: false },
  { id: 't3', label: 'Reserve Nishiki Market food tour', done: false },
];

const DEMO_NOTEBOOK: NotebookEntry[] = [
  {
    id: 'n1',
    title: 'December Japan Trip Draft',
    summary:
      'Tokyo → Hakone → Kyoto. 12 local photos matched with EXIF timestamps around Kiyomizu-dera and Nishiki Market.',
    cardType: 'timeline',
    savedAt: Date.now() - 3600_000,
  },
];

const INITIAL_TASKS: LocalTaskItem[] = IS_DEMO_MODE ? DEMO_TASKS : [];
const INITIAL_NOTEBOOK: NotebookEntry[] = IS_DEMO_MODE ? DEMO_NOTEBOOK : [];

async function loadPersistedList<T>(key: string, fallback: T[]): Promise<T[]> {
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

async function savePersistedList<T>(key: string, list: T[]): Promise<void> {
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

const CLEAN_INITIAL_THREAD: ChatThread = {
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

const START_THREAD = IS_DEMO_MODE ? INITIAL_JAPAN_THREAD : CLEAN_INITIAL_THREAD;

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [hardware, setHardware] = useState<HardwareStats>(DEFAULT_HARDWARE_STATS);
  const [models, setModels] = useState<OllamaModel[]>(DEFAULT_MODELS);
  const [threads, setThreads] = useState<ChatThread[]>([START_THREAD]);
  const [activeThreadId, setActiveThreadId] = useState<string>(START_THREAD.id);
  const [activeTab, setActiveTab] = useState<DockTab>('chat');
  const [showSettings, setShowSettings] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [wsNotes, setWsNotes] = useState<WorkspaceNote[]>([]);
  const [wsTasks, setWsTasks] = useState<WorkspaceTaskItem[]>([]);
  const [wsRoutines, setWsRoutines] = useState<SavedRoutineItem[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingThreadId, setStreamingThreadId] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [transientMood, setTransientMood] = useState<'launching' | 'happy' | null>(null);
  const moodTimerRef = useRef<number | null>(null);

  const flashMood = (mood: 'launching' | 'happy', ms = 2600) => {
    setTransientMood(mood);
    if (moodTimerRef.current !== null) window.clearTimeout(moodTimerRef.current);
    moodTimerRef.current = window.setTimeout(() => {
      setTransientMood(null);
      moodTimerRef.current = null;
    }, ms);
  };
  const [liveTokensPerSec, setLiveTokensPerSec] = useState<number | null>(null);
  const [killSwitchActive, setKillSwitchActive] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [lastResponseMs, setLastResponseMs] = useState<number | null>(null);
  const [tasks, setTasks] = useState<LocalTaskItem[]>(INITIAL_TASKS);
  const [notebook, setNotebook] = useState<NotebookEntry[]>(INITIAL_NOTEBOOK);
  const [proactiveFeed, setProactiveFeed] = useState<ProactiveFeedItem[]>([]);
  const [proactiveLoading, setProactiveLoading] = useState(false);
  const [proactiveBusy, setProactiveBusy] = useState<string | null>(null);
  const [proactiveError, setProactiveError] = useState<string | null>(null);
  const [goals, setGoals] = useState<ServerGoal[]>([]);
  const [reminders, setReminders] = useState<ServerReminder[]>([]);
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [showGoalForm, setShowGoalForm] = useState(false);
  const [newGoalTitle, setNewGoalTitle] = useState('');
  const [newGoalSteps, setNewGoalSteps] = useState('');
  const [showReminderForm, setShowReminderForm] = useState(false);
  const [newReminderTitle, setNewReminderTitle] = useState('');
  const [newReminderMinutes, setNewReminderMinutes] = useState('30');
  const [newReminderRepeat, setNewReminderRepeat] = useState<ReminderRepeat>('none');
  const [docStatus, setDocStatus] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const docInputRef = useRef<HTMLInputElement | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const serverThreadIdsRef = useRef<Record<string, string>>(loadServerThreadMap());
  const deletedThreadsRef = useRef<Set<string>>(new Set());

  // Hydrate persisted settings, chat threads, tasks & notebook from IndexedDB
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [savedSettings, savedThreads, savedTasks, savedNotebook] = await Promise.all([
        loadSettings(),
        loadThreads(),
        loadPersistedList<LocalTaskItem>(TASKS_STORAGE_KEY, INITIAL_TASKS),
        loadPersistedList<NotebookEntry>(NOTEBOOK_STORAGE_KEY, INITIAL_NOTEBOOK),
      ]);
      if (!mounted) return;
      if (savedSettings) {
        const next = { ...savedSettings };
        // Capture one-time #token=<hex> from local desktop launcher and strip it from the URL
        const hashMatch = window.location.hash.match(/(?:^#|&)token=([^&]+)/);
        if (hashMatch) {
          next.deviceToken = decodeURIComponent(hashMatch[1]);
          next.useAgentServer = true;
          next.agentServerUrl = window.location.origin;
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        setSettings(next);
      }
      if (savedThreads && savedThreads.length > 0) {
        setThreads(savedThreads);
        setActiveThreadId(savedThreads[0].id);
      }
      setTasks(savedTasks);
      setNotebook(savedNotebook);
      setHydrated(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Check real connectivity on startup / connection change
  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    const t0 = performance.now();
    if (settings.useAgentServer && settings.agentServerUrl.trim()) {
      void checkServerHealth(settings.agentServerUrl, settings.deviceToken).then((res) => {
        if (!active) return;
        const pingMs = Math.max(1, Math.round(performance.now() - t0));
        setHardware((prev) => ({
          ...prev,
          connected: Boolean(res.ok && res.ollamaOk !== false),
          pingMs: res.ok ? pingMs : null,
        }));
        if (res.ok && res.model && res.model !== settings.model) {
          setSettings((prev) => ({ ...prev, model: res.model! }));
        }
      });
    } else {
      void testConnection(settings.host).then((res) => {
        if (!active) return;
        setHardware((prev) => ({
          ...prev,
          connected: res.ok,
          pingMs: res.ok ? res.pingMs : null,
          ollamaVersion: res.version ?? prev.ollamaVersion,
        }));
      });
    }
    return () => {
      active = false;
    };
  }, [hydrated, settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, settings.host]);

  // Hydrate server-authoritative threads when Agent Server mode is active
  useEffect(() => {
    if (!hydrated || !settings.useAgentServer || !settings.agentServerUrl.trim()) return;
    let active = true;
    void fetchServerThreads(settings.agentServerUrl, settings.deviceToken)
      .then(async (summaries) => {
        if (!active || summaries.length === 0) return;
        const details = await Promise.all(
          summaries.slice(0, 10).map((s) =>
            fetchServerThread(settings.agentServerUrl, settings.deviceToken, s.id).catch(() => null)
          )
        );
        if (!active) return;
        const hydratedThreads: ChatThread[] = details
          .filter((d): d is NonNullable<typeof d> => Boolean(d))
          .map((d) => {
            serverThreadIdsRef.current[d.id] = d.id;
            const messages: ChatMessage[] = (d.messages ?? [])
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .map((m, idx) => {
                if (m.role === 'assistant') {
                  const parsed = parseMuseReply(m.content);
                  return {
                    id: `${d.id}-m-${idx}`,
                    role: 'assistant',
                    content: parsed.say,
                    cards: parsed.cards.length > 0 ? parsed.cards : undefined,
                    chips: parsed.chips.length > 0 ? parsed.chips : undefined,
                    timestamp: m.created_at ?? d.updated_at,
                  };
                }
                return {
                  id: `${d.id}-m-${idx}`,
                  role: 'user',
                  content: m.content,
                  timestamp: m.created_at ?? d.updated_at,
                };
              });
            return {
              id: d.id,
              title: d.title,
              updatedAt: d.updated_at,
              messages: messages.length > 0 ? messages : CLEAN_INITIAL_THREAD.messages,
            };
          });
        if (hydratedThreads.length > 0) {
          saveServerThreadMap(serverThreadIdsRef.current);
          setThreads(hydratedThreads);
          setActiveThreadId(hydratedThreads[0].id);
        }
      })
      .catch(() => {
        // Server offline — keep local cached threads
      });
    return () => {
      active = false;
    };
  }, [hydrated, settings.useAgentServer, settings.agentServerUrl, settings.deviceToken]);

  // Persist settings
  useEffect(() => {
    if (!hydrated) return;
    void saveSettings(settings);
  }, [settings, hydrated]);

  // Apply flavour theme attribute to document root
  useEffect(() => {
    document.documentElement.dataset.flavour = settings.flavour || 'strawberry';
  }, [settings.flavour]);

  // Persist threads when localHistory is enabled
  useEffect(() => {
    if (!hydrated || !settings.localHistory) return;
    void saveThreads(threads);
  }, [threads, settings.localHistory, hydrated]);

  // Persist tasks & notebook to IndexedDB
  useEffect(() => {
    if (!hydrated) return;
    void savePersistedList(TASKS_STORAGE_KEY, tasks);
  }, [tasks, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    void savePersistedList(NOTEBOOK_STORAGE_KEY, notebook);
  }, [notebook, hydrated]);

  // Sync Tasks, Goals, Reminders, Notebook & Activity from Home-PC Agent Server when enabled
  useEffect(() => {
    if (!hydrated || !settings.useAgentServer) return;
    let active = true;

    if (activeTab === 'tasks') {
      void fetchServerTasks(settings.agentServerUrl, settings.deviceToken)
        .then((serverTasks) => {
          if (!active || serverTasks.length === 0) return;
          setTasks((prev) => {
            const seen = new Set(prev.map((t) => t.id));
            const merged = [...prev];
            for (const st of serverTasks) {
              const id = `srv-${st.id}`;
              if (!seen.has(id)) {
                merged.unshift({
                  id,
                  label: st.title,
                  done: st.status === 'done',
                });
              }
            }
            return merged;
          });
        })
        .catch(() => {
          // Offline or unreachable — keep local IndexedDB tasks
        });

      void fetchGoals(settings.agentServerUrl, settings.deviceToken)
        .then((list) => {
          if (active) setGoals(list);
        })
        .catch(() => {
          // Keep current local goals
        });

      void fetchReminders(settings.agentServerUrl, settings.deviceToken)
        .then((list) => {
          if (active) setReminders(list);
        })
        .catch(() => {
          // Keep current local reminders
        });
    } else if (activeTab === 'widgets') {
      setActivityLoading(true);
      void fetchActivity(settings.agentServerUrl, settings.deviceToken)
        .then((entries) => {
          if (active) setActivityLog(entries);
        })
        .catch(() => {
          // Keep current activity log
        })
        .finally(() => {
          if (active) setActivityLoading(false);
        });
    } else if (activeTab === 'notebook') {
      void fetchServerArtifacts(settings.agentServerUrl, settings.deviceToken)
        .then((artifacts) => {
          if (!active || artifacts.length === 0) return;
          setNotebook((prev) => {
            const seen = new Set(prev.map((n) => n.id));
            const merged = [...prev];
            for (const art of artifacts) {
              const id = `srv-${art.id}`;
              if (!seen.has(id)) {
                merged.unshift({
                  id,
                  title: art.title,
                  summary: art.content,
                  cardType: 'summary',
                  savedAt: art.created_at ?? Date.now(),
                });
              }
            }
            return merged;
          });
        })
        .catch(() => {
          // Offline or unreachable — keep local IndexedDB notebook
        });
    } else if (activeTab === 'insights') {
      setProactiveLoading(true);
      setProactiveError(null);
      void fetchProactiveFeed(settings.agentServerUrl, settings.deviceToken)
        .then((items) => {
          if (!active) return;
          setProactiveFeed(items);
        })
        .catch((err) => {
          if (!active) return;
          setProactiveError(
            err instanceof Error ? err.message : 'Unable to reach Home-PC Agent Server'
          );
        })
        .finally(() => {
          if (active) setProactiveLoading(false);
        });
    }

    return () => {
      active = false;
    };
  }, [hydrated, settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, activeTab]);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? threads[0];

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const updateHardware = (patch: Partial<HardwareStats>) => {
    setHardware((prev) => ({ ...prev, ...patch }));
  };

  const updateThreadMessages = (
    threadId: string,
    updater: (prev: ChatMessage[]) => ChatMessage[],
    newTitle?: string
  ) => {
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? {
              ...t,
              title: newTitle ?? t.title,
              updatedAt: Date.now(),
              messages: updater(t.messages),
            }
          : t
      )
    );
  };

  const handleStopStreaming = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setStreamingThreadId(null);
    setIsGeneratingImage(false);
  };

  const handleToggleKillSwitch = () => {
    if (!killSwitchActive) {
      abortRef.current?.abort();
      abortRef.current = null;
      setIsStreaming(false);
      setStreamingThreadId(null);
      setIsGeneratingImage(false);
      setKillSwitchActive(true);
      if (settings.useAgentServer) {
        void triggerServerKill(settings.agentServerUrl, settings.deviceToken).catch(() => {
          // Best-effort server stop
        });
      }
      return;
    }

    setKillSwitchActive(false);
    if (settings.useAgentServer) {
      void resetServerKill(settings.agentServerUrl, settings.deviceToken).catch(() => {
        // Best-effort server reset
      });
    }
  };

  const handleSendMessage = async (text: string, images?: string[], forceImagine = false) => {
    if (!activeThread || isStreaming || isGeneratingImage) return;
    const threadId = activeThread.id;

    const parsedImagine = parseImaginePrompt(text);
    const imaginePrompt = parsedImagine ?? (forceImagine ? text.trim() : null);

    if (imaginePrompt) {
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: parsedImagine ? text : `/imagine ${imaginePrompt}`,
        timestamp: Date.now(),
      };

      const updatedTitle =
        activeThread.messages.length <= 1 && activeThread.title === 'New Local Chat'
          ? imaginePrompt.slice(0, 34)
          : undefined;

      updateThreadMessages(threadId, (prev) => [...prev, userMsg], updatedTitle);

      const controller = new AbortController();
      abortRef.current = controller;
      setIsGeneratingImage(true);

      try {
        const generated = await generateImage({
          endpoint: settings.imageGenEndpoint,
          prompt: imaginePrompt,
          signal: controller.signal,
        });

        const assistantMsg: ChatMessage = {
          id: `a-${Date.now() + 1}`,
          role: 'assistant',
          content:
            generated.source === 'local'
              ? `Generated locally for “${generated.prompt}”.`
              : `Here is a local preview for “${generated.prompt}”.`,
          timestamp: Date.now() + 1,
          generatedImage: generated,
        };

        updateThreadMessages(threadId, (prev) => [...prev, assistantMsg]);
      } catch {
        updateThreadMessages(threadId, (prev) => [
          ...prev,
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            content: 'Image generation stopped.',
            timestamp: Date.now() + 1,
          },
        ]);
      } finally {
        abortRef.current = null;
        setIsGeneratingImage(false);
      }
      return;
    }

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      images,
    };

    const assistantId = `a-${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: Date.now() + 1,
    };

    const updatedTitle =
      activeThread.messages.length <= 1 && activeThread.title === 'New Local Chat'
        ? text.slice(0, 34)
        : undefined;

    const historyForApi = [
      {
        role: 'system' as const,
        content: buildSystemPrompt(BRAND.name),
      },
      ...activeThread.messages.map((m) => ({
        role: m.role,
        content: m.content,
        images: m.images?.map((img) => img.replace(/^data:image\/[^;]+;base64,/, '')),
      })),
      {
        role: 'user' as const,
        content: text,
        images: images?.map((img) => img.replace(/^data:image\/[^;]+;base64,/, '')),
      },
    ];

    updateThreadMessages(threadId, (prev) => [...prev, userMsg, assistantMsg], updatedTitle);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);
    setStreamingThreadId(threadId);
    if (/^(?:(?:hey|ok)\s+)?(?:mochi|puiu)?[\s,]*(?:open|launch|start|search|take a screenshot|screenshot|volume|play|pause|mute)/i.test(text.trim())) {
      flashMood('launching', 2200);
    }
    setLiveTokensPerSec(null);
    const startedAt = performance.now();

    if (settings.useAgentServer) {
      let accumulatedSay = '';
      try {
        const res = await streamAgentChat({
          url: settings.agentServerUrl,
          token: settings.deviceToken,
          threadId: serverThreadIdsRef.current[threadId],
          text,
          images: images?.map((img) => img.replace(/^data:image\/[^;]+;base64,/, '')),
          signal: controller.signal,
          onSay: (delta) => {
            accumulatedSay += delta;
            updateThreadMessages(threadId, (prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m))
            );
          },
          onCard: (card) => {
            updateThreadMessages(threadId, (prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, cards: [...(m.cards ?? []), card] } : m
              )
            );
          },
          onChips: (chips) => {
            updateThreadMessages(threadId, (prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, chips } : m))
            );
          },
        });

        setLastResponseMs(Math.max(1, Math.round(performance.now() - startedAt)));

        if (res.threadId && !deletedThreadsRef.current.has(threadId)) {
          serverThreadIdsRef.current = {
            ...serverThreadIdsRef.current,
            [threadId]: res.threadId,
          };
          saveServerThreadMap(serverThreadIdsRef.current);
        }

        if (ttsEnabled && accumulatedSay.trim()) {
          void speakLocalText(
            settings.agentServerUrl,
            settings.deviceToken,
            accumulatedSay.trim()
          ).catch(() => {
            // Non-fatal local TTS error
          });
        }
      } catch (err) {
        const errMsg =
          err instanceof Error && err.name !== 'AbortError'
            ? `Agent server error: ${err.message}`
            : 'Generation stopped.';
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => (m.id === assistantId && !m.content ? { ...m, content: errMsg } : m))
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsStreaming(false);
          setStreamingThreadId(null);
          flashMood('happy', 2600);
          setLiveTokensPerSec(null);
        }
      }
      return;
    }

    try {
      const result = await streamChat({
        host: settings.host,
        model: settings.model,
        messages: historyForApi,
        stream: settings.streamResponses,
        format: 'json',
        signal: controller.signal,
        onToken: (_delta, tokPerSec) => {
          // Keep raw JSON hidden while streaming; ChatView shows a calm typing state.
          setLiveTokensPerSec(tokPerSec);
        },
      });

      setLastResponseMs(Math.max(1, Math.round(performance.now() - startedAt)));

      const parsed = parseMuseReply(result.content);

      updateThreadMessages(threadId, (prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: parsed.say || result.content,
                cards: parsed.cards.length > 0 ? parsed.cards : undefined,
                chips: parsed.chips.length > 0 ? parsed.chips : undefined,
                tokensPerSec: result.tokensPerSec,
              }
            : m
        )
      );

      if (result.tokensPerSec > 0) {
        updateHardware({ tokensPerSec: Math.round(result.tokensPerSec) });
      }
    } catch {
      updateThreadMessages(threadId, (prev) =>
        prev.map((m) =>
          m.id === assistantId && !m.content
            ? { ...m, content: 'Generation stopped.' }
            : m
        )
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setIsStreaming(false);
        setStreamingThreadId(null);
        setLiveTokensPerSec(null);
      }
    }
  };

  const handleQuickAction = (action: QuickAction) => {
    if (action.action === 'hardware-stats') {
      setShowSettings(true);
      return;
    }
    if (action.action === 'check-folder') {
      void handleSendMessage(
        action.prompt || 'Scan /storage/photos/ and summarize the Japan December Trip folder.'
      );
      return;
    }
    if (action.action === 'plan-itinerary') {
      void handleSendMessage(
        action.prompt || 'Yes, generate a detailed 3-day Tokyo, Hakone, and Kyoto itinerary.'
      );
      return;
    }
    if (action.prompt) {
      void handleSendMessage(action.prompt);
    }
  };

  const handleSaveToTasks = (items: Array<{ text: string; done?: boolean }>, title: string) => {
    setTasks((prev) => {
      const existingLabels = new Set(prev.map((t) => t.label.toLowerCase()));
      const additions: LocalTaskItem[] = items
        .filter((it) => !existingLabels.has(it.text.toLowerCase()))
        .map((it, idx) => ({
          id: `task-${Date.now()}-${idx}`,
          label: it.text,
          done: Boolean(it.done),
        }));
      return [...additions, ...prev];
    });

    if (settings.useAgentServer) {
      const prompt = items.map((i) => i.text).join('; ');
      void createServerTask(settings.agentServerUrl, settings.deviceToken, title, prompt).catch(
        () => {
          // Local IndexedDB task already saved
        }
      );
    }
  };

  const handleSaveToNotebook = (entry: NotebookEntry) => {
    setNotebook((prev) => [entry, ...prev]);

    if (settings.useAgentServer) {
      void saveServerArtifact(
        settings.agentServerUrl,
        settings.deviceToken,
        entry.title,
        entry.summary,
        entry.cardType
      ).catch(() => {
        // Local IndexedDB note already saved
      });
    }
  };

  const handleApprovalDecision = (approvalId: string, approved: boolean, action: string) => {
    if (!settings.useAgentServer || !activeThread) {
      void handleSendMessage(approved ? `Approved: ${action}` : `Not now for: ${action}`);
      return;
    }

    const threadId = activeThread.id;
    const assistantId = `a-approval-${Date.now()}`;
    updateThreadMessages(threadId, (prev) => [
      ...prev,
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);
    setStreamingThreadId(threadId);
    if (approved) {
      flashMood('launching', 2200);
    }

    void respondToApproval({
      url: settings.agentServerUrl,
      token: settings.deviceToken,
      approvalId,
      approve: approved,
      signal: controller.signal,
      onSay: (delta) => {
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m))
        );
      },
      onCard: (card) => {
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, cards: [...(m.cards ?? []), card] } : m
          )
        );
      },
      onChips: (chips) => {
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, chips } : m))
        );
      },
    })
      .catch((err) => {
        const errMsg =
          err instanceof Error ? `Approval response failed: ${err.message}` : 'Approval failed.';
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => (m.id === assistantId && !m.content ? { ...m, content: errMsg } : m))
        );
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsStreaming(false);
          setStreamingThreadId(null);
          if (approved) {
            flashMood('happy', 2600);
          }
        }
      });
  };

  const handleNewChat = () => {
    const newThread: ChatThread = {
      id: `thread-${Date.now()}`,
      title: 'New Local Chat',
      updatedAt: Date.now(),
      messages: [
        {
          id: `intro-${Date.now()}`,
          role: 'assistant',
          content: `Here by the lamp. Everything stays on your Home PC — what are we working on?`,
          timestamp: Date.now(),
        },
      ],
    };
    setThreads((prev) => [newThread, ...prev]);
    setActiveThreadId(newThread.id);
    setActiveTab('chat');
  };

  const handleDeleteThread = (threadId: string) => {
    deletedThreadsRef.current.add(threadId);

    // If the user deletes the thread that is actively streaming, abort immediately
    if (streamingThreadId === threadId) {
      abortRef.current?.abort();
      abortRef.current = null;
      setIsStreaming(false);
      setStreamingThreadId(null);
      setLiveTokensPerSec(null);
    }

    const serverId = serverThreadIdsRef.current[threadId] ?? threadId;
    if (settings.useAgentServer) {
      void deleteServerThread(settings.agentServerUrl, settings.deviceToken, serverId).catch(
        () => {
          // Best-effort server deletion; local state updates immediately
        }
      );
    }

    if (threadId in serverThreadIdsRef.current) {
      const nextMap = { ...serverThreadIdsRef.current };
      delete nextMap[threadId];
      serverThreadIdsRef.current = nextMap;
      saveServerThreadMap(nextMap);
    }

    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== threadId);
      if (next.length === 0) {
        const freshThread: ChatThread = {
          id: `thread-${Date.now()}`,
          title: 'New Local Chat',
          updatedAt: Date.now(),
          messages: [],
        };
        setActiveThreadId(freshThread.id);
        return [freshThread];
      }
      if (threadId === activeThreadId) {
        setActiveThreadId(next[0].id);
      }
      return next;
    });
  };

  const handleRunBriefing = async () => {
    if (!settings.useAgentServer || proactiveBusy) return;
    setProactiveBusy('briefing');
    setProactiveError(null);
    try {
      const item = await triggerBriefing(settings.agentServerUrl, settings.deviceToken);
      if (item) {
        setProactiveFeed((prev) => [item, ...prev.filter((p) => p.id !== item.id)]);
      } else {
        const items = await fetchProactiveFeed(settings.agentServerUrl, settings.deviceToken);
        setProactiveFeed(items);
      }
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Failed to run morning briefing');
    } finally {
      setProactiveBusy(null);
    }
  };

  const handleScanCalendar = async () => {
    if (!settings.useAgentServer || proactiveBusy) return;
    setProactiveBusy('scan');
    setProactiveError(null);
    try {
      const newItems = await triggerConflictScan(settings.agentServerUrl, settings.deviceToken);
      if (newItems.length > 0) {
        setProactiveFeed((prev) => {
          const seen = new Set(newItems.map((i) => i.id));
          return [...newItems, ...prev.filter((p) => !seen.has(p.id))];
        });
      } else {
        const items = await fetchProactiveFeed(settings.agentServerUrl, settings.deviceToken);
        setProactiveFeed(items);
      }
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Failed to scan calendar');
    } finally {
      setProactiveBusy(null);
    }
  };

  const handleProactiveAction = async (actionId: string, execute: boolean) => {
    if (!settings.useAgentServer || proactiveBusy) return;
    setProactiveBusy(actionId);
    setProactiveError(null);
    try {
      await respondProactiveAction(settings.agentServerUrl, settings.deviceToken, actionId, execute);
      setProactiveFeed((prev) =>
        prev.map((item) =>
          item.actionId === actionId
            ? { ...item, status: execute ? 'executed' : 'dismissed' }
            : item
        )
      );
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Action request failed');
    } finally {
      setProactiveBusy(null);
    }
  };

  const handleAddGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newGoalTitle.trim();
    if (!title) return;
    const stepTexts = newGoalSteps
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const stepsList = stepTexts.length > 0 ? stepTexts : ['First step'];

    setNewGoalTitle('');
    setNewGoalSteps('');
    setShowGoalForm(false);

    if (settings.useAgentServer) {
      try {
        const created = await createGoal(settings.agentServerUrl, settings.deviceToken, {
          title,
          steps: stepsList,
        });
        setGoals((prev) => [created, ...prev]);
        return;
      } catch {
        // Fall back to local goal
      }
    }

    const now = Date.now();
    setGoals((prev) => [
      {
        id: `local-goal-${now}`,
        title,
        status: 'active',
        steps: stepsList.map((text) => ({ text, done: false })),
        createdAt: now,
        updatedAt: now,
      },
      ...prev,
    ]);
  };

  const handleToggleGoalStep = (goalId: string, stepIndex: number, nextDone: boolean) => {
    setGoals((prev) =>
      prev.map((g) => {
        if (g.id !== goalId) return g;
        const steps = g.steps.map((s, idx) => (idx === stepIndex ? { ...s, done: nextDone } : s));
        const allDone = steps.length > 0 && steps.every((s) => s.done);
        return { ...g, steps, status: allDone ? 'done' : 'active', updatedAt: Date.now() };
      })
    );
    if (settings.useAgentServer && !goalId.startsWith('local-goal-')) {
      void toggleGoalStep(
        settings.agentServerUrl,
        settings.deviceToken,
        goalId,
        stepIndex,
        nextDone
      ).catch(() => {
        // Keep optimistic UI state
      });
    }
  };

  const handleDeleteGoal = (goalId: string) => {
    setGoals((prev) => prev.filter((g) => g.id !== goalId));
    if (settings.useAgentServer && !goalId.startsWith('local-goal-')) {
      void deleteGoal(settings.agentServerUrl, settings.deviceToken, goalId).catch(() => {
        // Keep optimistic UI state
      });
    }
  };

  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newReminderTitle.trim();
    if (!title) return;
    const mins = Math.max(1, Number(newReminderMinutes) || 30);
    const triggerAt = Date.now() + mins * 60_000;

    setNewReminderTitle('');
    setNewReminderMinutes('30');
    setNewReminderRepeat('none');
    setShowReminderForm(false);

    if (settings.useAgentServer) {
      try {
        const created = await createReminder(settings.agentServerUrl, settings.deviceToken, {
          title,
          triggerAt,
          repeat: newReminderRepeat,
        });
        setReminders((prev) => [created, ...prev]);
        return;
      } catch {
        // Fall back to local reminder
      }
    }

    const now = Date.now();
    setReminders((prev) => [
      {
        id: `local-rem-${now}`,
        title,
        triggerAt,
        repeat: newReminderRepeat,
        status: 'pending',
        createdAt: now,
      },
      ...prev,
    ]);
  };

  const handleDeleteReminder = (reminderId: string) => {
    setReminders((prev) => prev.filter((r) => r.id !== reminderId));
    if (settings.useAgentServer && !reminderId.startsWith('local-rem-')) {
      void deleteReminder(settings.agentServerUrl, settings.deviceToken, reminderId).catch(() => {
        // Keep optimistic UI state
      });
    }
  };

  const handleUploadDocFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const rawText = await file.text();
      const text = rawText.slice(0, 16_384);
      const preview = text.trim().slice(0, 220) || '(Empty document)';

      if (settings.useAgentServer) {
        try {
          const uploaded = await uploadDocument(
            settings.agentServerUrl,
            settings.deviceToken,
            file.name,
            text
          );
          setNotebook((prev) => [
            {
              id: `srv-${uploaded.id}`,
              title: uploaded.title || file.name,
              summary: preview,
              cardType: 'summary',
              savedAt: uploaded.created_at ?? Date.now(),
            },
            ...prev,
          ]);
          setDocStatus(`Uploaded ${file.name} to Home PC Notebook.`);
          return;
        } catch {
          // Fall back to local Notebook save
        }
      }

      setNotebook((prev) => [
        {
          id: `doc-${Date.now()}`,
          title: file.name,
          summary: preview,
          cardType: 'summary',
          savedAt: Date.now(),
        },
        ...prev,
      ]);
      setDocStatus(`Saved ${file.name} locally to Notebook.`);
    } catch {
      setDocStatus('Could not read document file.');
    }
  };

  const handleRefreshActivity = () => {
    if (!settings.useAgentServer) return;
    setActivityLoading(true);
    void fetchActivity(settings.agentServerUrl, settings.deviceToken)
      .then((entries) => setActivityLog(entries))
      .catch(() => {
        // Offline
      })
      .finally(() => setActivityLoading(false));
  };

  const renderSecondaryTab = () => {
    const tabMeta: Record<Exclude<DockTab, 'chat' | 'settings'>, { title: string; subtitle: string; icon: React.ReactNode }> = {
      notebook: {
        title: 'Local Notebook',
        subtitle: 'Private notes synced from your chats',
        icon: <FileText className="h-4 w-4 text-[var(--ink-muted)]" />,
      },
      insights: {
        title: settings.useAgentServer ? 'Proactive Feed' : 'Local Insights',
        subtitle: settings.useAgentServer
          ? 'Briefings & calendar nudges from Home PC'
          : `Powered by ${settings.model} on ${hardware.gpuName}`,
        icon: <Lightbulb className="h-4 w-4 text-[var(--ink-muted)]" />,
      },
      tasks: {
        title: 'Trip Tasks',
        subtitle: 'Stored locally in your browser',
        icon: <CheckSquare className="h-4 w-4 text-[var(--ink-muted)]" />,
      },
      widgets: {
        title: 'Local Widgets',
        subtitle: 'Quick tools on your Home PC',
        icon: <LayoutGrid className="h-4 w-4 text-[var(--ink-muted)]" />,
      },
    };

    if (activeTab === 'chat' || activeTab === 'settings') return null;
    const meta = tabMeta[activeTab];

    return (
      <div className="flex flex-1 flex-col min-h-0 px-4 pt-4 pb-3 overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5">
            <MuseAvatar size={34} state={mascotState} />
            <div>
              <h1 className="font-display text-[17px] font-semibold text-[var(--ink-primary)] leading-tight">
                {meta.title}
              </h1>
              <p className="text-[12px] text-[var(--ink-muted)]">{meta.subtitle}</p>
            </div>
          </div>
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-[var(--shadow-clay-sm)] border border-[var(--border-soft)]">
            {meta.icon}
          </span>
        </div>

        {activeTab === 'notebook' && (
          <div className="space-y-3">
            <input
              ref={docInputRef}
              type="file"
              accept=".txt,.md,.csv,.json"
              onChange={(e) => void handleUploadDocFile(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => docInputRef.current?.click()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 text-[12.5px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:opacity-95 active:scale-[0.98]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload Doc (.txt/.md/.csv/.json)</span>
            </button>
            {docStatus && (
              <p className="text-center text-[11.5px] font-medium text-[var(--ok)]">{docStatus}</p>
            )}
            {notebook.map((entry) => (
              <div key={entry.id} className="mochi-clay rounded-[22px] p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    {entry.title}
                  </p>
                  <span className="rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] capitalize">
                    {entry.cardType}
                  </span>
                </div>
                <p className="mt-1 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                  {entry.summary}
                </p>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className="w-full rounded-2xl bg-[var(--bg-surface-soft)] py-2.5 text-[13px] font-medium text-[var(--ink-primary)] hover:opacity-90 transition"
            >
              Return to Chat Thread
            </button>
          </div>
        )}

        {activeTab === 'insights' && (
          <div className="space-y-3">
            {settings.useAgentServer ? (
              <>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={proactiveBusy !== null}
                    onClick={() => void handleRunBriefing()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                  >
                    {proactiveBusy === 'briefing' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sun className="h-3.5 w-3.5" />
                    )}
                    <span>Run Briefing</span>
                  </button>
                  <button
                    type="button"
                    disabled={proactiveBusy !== null}
                    onClick={() => void handleScanCalendar()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink-primary)] border border-[var(--border-soft)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                  >
                    {proactiveBusy === 'scan' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Calendar className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    )}
                    <span>Scan Calendar</span>
                  </button>
                </div>

                {proactiveError && (
                  <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)]/25 px-3.5 py-2.5 text-[12px] font-medium text-[var(--danger)]">
                    {proactiveError}
                  </div>
                )}

                {proactiveLoading && proactiveFeed.length === 0 ? (
                  <div className="mochi-clay rounded-[22px] p-5 flex items-center justify-center gap-2 text-[13px] text-[var(--ink-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading proactive feed…</span>
                  </div>
                ) : proactiveFeed.length === 0 ? (
                  <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                    <Sparkles className="h-4 w-4 text-[var(--accent)] mt-0.5 shrink-0" />
                    <div>
                      <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                        All caught up
                      </p>
                      <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                        No briefings or calendar nudges yet. Tap Run Briefing or Scan Calendar above to check your schedule.
                      </p>
                    </div>
                  </div>
                ) : (
                  proactiveFeed.map((item) => (
                    <div key={item.id} className="mochi-clay rounded-[22px] p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                              item.kind === 'nudge'
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)]'
                            }`}
                          >
                            {item.kind === 'nudge' ? 'Conflict Nudge' : 'Morning Briefing'}
                          </span>
                          <p className="mt-1 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                            {item.title}
                          </p>
                        </div>
                        {item.status !== 'active' && (
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize ${
                              item.status === 'executed'
                                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)]'
                            }`}
                          >
                            {item.status}
                          </span>
                        )}
                      </div>

                      {item.say && (
                        <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed whitespace-pre-wrap">
                          {item.say}
                        </p>
                      )}

                      {item.cards.length > 0 && (
                        <LiveCards
                          cards={item.cards}
                          onSaveToTasks={handleSaveToTasks}
                          onSaveToNotebook={handleSaveToNotebook}
                        />
                      )}

                      {item.actionId && item.status === 'active' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={proactiveBusy !== null}
                            onClick={() => void handleProactiveAction(item.actionId!, true)}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                          >
                            {proactiveBusy === item.actionId ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" strokeWidth={2.4} />
                            )}
                            <span>Approve &amp; Execute</span>
                          </button>
                          <button
                            type="button"
                            disabled={proactiveBusy !== null}
                            onClick={() => void handleProactiveAction(item.actionId!, false)}
                            className="inline-flex items-center rounded-full bg-[var(--bg-surface-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] active:scale-[0.98] disabled:opacity-55 transition"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </>
            ) : (
              <>
                <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                  <Sparkles className="h-4 w-4 text-[var(--accent)] mt-0.5 shrink-0" />
                  <div>
                    <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                      Proactive Briefings &amp; Calendar Nudges
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                      Enable{' '}
                      <span className="font-medium text-[var(--ink-primary)]">
                        Use Agent Server
                      </span>{' '}
                      in Settings to receive morning briefings, calendar conflict nudges, and
                      one-tap approvals from your Home PC.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowSettings(true)}
                      className="mt-2.5 inline-flex items-center rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:opacity-90 transition"
                    >
                      Open Settings
                    </button>
                  </div>
                </div>
                <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                  <ShieldCheck className="h-4 w-4 text-[var(--ok)] mt-0.5 shrink-0" />
                  <div>
                    <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                      Zero Cloud Telemetry
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)]">
                      All prompts, photos, and chat history stay between this phone and your Home PC
                      over {hardware.connectionMode}.
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'tasks' && (
          <div className="space-y-4">
            {/* Goals Section */}
            <section className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                  <Target className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Goals</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGoalForm((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition hover:opacity-90"
                >
                  <Plus className="h-3 w-3" />
                  <span>Add Goal</span>
                </button>
              </div>

              {showGoalForm && (
                <form
                  onSubmit={(e) => void handleAddGoal(e)}
                  className="mochi-clay rounded-[20px] p-3.5 space-y-2"
                >
                  <input
                    type="text"
                    value={newGoalTitle}
                    onChange={(e) => setNewGoalTitle(e.target.value)}
                    placeholder="Goal title (e.g. Plan Lisbon weekend)"
                    className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newGoalSteps}
                    onChange={(e) => setNewGoalSteps(e.target.value)}
                    placeholder="Steps separated by commas"
                    className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowGoalForm(false)}
                      className="rounded-full bg-[var(--bg-surface-soft)] px-3 py-1 text-[11.5px] text-[var(--ink-muted)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-full bg-[var(--accent)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)]"
                    >
                      Save Goal
                    </button>
                  </div>
                </form>
              )}

              {goals.length === 0 ? (
                <div className="mochi-clay rounded-[20px] p-3.5 text-[12.5px] text-[var(--ink-muted)]">
                  No active goals yet. Tap + Add Goal or ask Mochi to create one.
                </div>
              ) : (
                goals.map((goal) => {
                  const doneCount = goal.steps.filter((s) => s.done).length;
                  const pct =
                    goal.steps.length > 0 ? Math.round((doneCount / goal.steps.length) * 100) : 0;
                  return (
                    <div key={goal.id} className="mochi-clay rounded-[20px] p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                            {goal.title}
                          </p>
                          <p className="text-[11px] text-[var(--ink-muted)]">
                            {doneCount}/{goal.steps.length} steps ({pct}%)
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteGoal(goal.id)}
                          aria-label={`Delete goal ${goal.title}`}
                          className="rounded-full p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-soft)]">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="space-y-1 pt-0.5">
                        {goal.steps.map((step, sIdx) => (
                          <button
                            key={`${goal.id}-s-${sIdx}`}
                            type="button"
                            onClick={() => handleToggleGoalStep(goal.id, sIdx, !step.done)}
                            className="flex w-full items-center gap-2 rounded-xl px-1.5 py-1 text-left hover:bg-[var(--bg-surface-soft)]"
                          >
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                                step.done
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                                  : 'border-[var(--border-soft)] bg-[var(--bg-surface)]'
                              }`}
                            >
                              {step.done && <Check className="h-2.5 w-2.5" strokeWidth={2.6} />}
                            </span>
                            <span
                              className={`text-[12.5px] ${
                                step.done
                                  ? 'line-through text-[var(--ink-muted)]'
                                  : 'text-[var(--ink-primary)]'
                              }`}
                            >
                              {step.text}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </section>

            {/* Reminders Section */}
            <section className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                  <Bell className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Reminders</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowReminderForm((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition hover:opacity-90"
                >
                  <Plus className="h-3 w-3" />
                  <span>Add Reminder</span>
                </button>
              </div>

              {showReminderForm && (
                <form
                  onSubmit={(e) => void handleAddReminder(e)}
                  className="mochi-clay rounded-[20px] p-3.5 space-y-2"
                >
                  <input
                    type="text"
                    value={newReminderTitle}
                    onChange={(e) => setNewReminderTitle(e.target.value)}
                    placeholder="Reminder (e.g. Call dentist)"
                    className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={10080}
                      value={newReminderMinutes}
                      onChange={(e) => setNewReminderMinutes(e.target.value)}
                      aria-label="In minutes"
                      className="w-24 rounded-xl bg-[var(--bg-surface-soft)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] focus:outline-none"
                    />
                    <span className="text-[12px] text-[var(--ink-muted)]">min</span>
                    <select
                      value={newReminderRepeat}
                      onChange={(e) => setNewReminderRepeat(e.target.value as ReminderRepeat)}
                      aria-label="Repeat cadence"
                      className="ml-auto rounded-xl bg-[var(--bg-surface-soft)] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] focus:outline-none"
                    >
                      <option value="none">Once</option>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                    </select>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowReminderForm(false)}
                      className="rounded-full bg-[var(--bg-surface-soft)] px-3 py-1 text-[11.5px] text-[var(--ink-muted)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-full bg-[var(--accent)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)]"
                    >
                      Save
                    </button>
                  </div>
                </form>
              )}

              {reminders.length === 0 ? (
                <div className="mochi-clay rounded-[20px] p-3.5 text-[12.5px] text-[var(--ink-muted)]">
                  No reminders scheduled.
                </div>
              ) : (
                reminders.map((rem) => (
                  <div
                    key={rem.id}
                    className="mochi-clay flex items-center justify-between gap-2 rounded-[20px] p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {rem.title}
                      </p>
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {new Date(rem.triggerAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {rem.repeat !== 'none' ? ` • ${rem.repeat}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteReminder(rem.id)}
                      aria-label={`Delete reminder ${rem.title}`}
                      className="rounded-full p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </section>

            {/* Checklist Tasks Section */}
            <section className="space-y-2">
              <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                <CheckSquare className="h-3.5 w-3.5 text-[var(--ok)]" />
                <span>Tasks</span>
              </div>
              {tasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() =>
                    setTasks((prev) =>
                      prev.map((t) => (t.id === task.id ? { ...t, done: !t.done } : t))
                    )
                  }
                  className="mochi-clay flex w-full items-center gap-3 rounded-[20px] p-3.5 text-left"
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                      task.done
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--border-soft)] bg-[var(--bg-surface)]'
                    }`}
                  >
                    {task.done && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                  </span>
                  <span
                    className={`text-[13.5px] ${
                      task.done
                        ? 'line-through text-[var(--ink-muted)]'
                        : 'text-[var(--ink-primary)]'
                    }`}
                  >
                    {task.label}
                  </span>
                </button>
              ))}
            </section>
          </div>
        )}

        {activeTab === 'widgets' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                className="mochi-clay rounded-[22px] p-4 text-left hover:opacity-95 transition"
              >
                <Cpu className="h-5 w-5 text-[var(--accent)]" />
                <p className="mt-2.5 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                  GPU Monitor
                </p>
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  {hardware.vramUsedGb} GB • {hardware.tokensPerSec} tok/s
                </p>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('chat');
                  void handleSendMessage('Scan /storage/photos/ for new travel photos.');
                }}
                className="mochi-clay rounded-[22px] p-4 text-left hover:opacity-95 transition"
              >
                <FolderOpen className="h-5 w-5 text-[var(--ok)]" />
                <p className="mt-2.5 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                  Photo Scanner
                </p>
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">/storage/photos/</p>
              </button>
            </div>

            {/* Activity & Audit Log Card */}
            <section className="mochi-clay rounded-[22px] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Activity className="h-4 w-4 text-[var(--accent)]" />
                  <h2 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    Activity &amp; Audit Log
                  </h2>
                </div>
                {settings.useAgentServer && (
                  <button
                    type="button"
                    onClick={handleRefreshActivity}
                    aria-label="Refresh activity log"
                    className="rounded-full p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${activityLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>

              {!settings.useAgentServer ? (
                <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
                  Enable Agent Server in Settings to view live tool executions, approvals, and
                  response timings.
                </p>
              ) : activityLoading && activityLog.length === 0 ? (
                <div className="flex items-center gap-2 py-2 text-[12px] text-[var(--ink-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Loading activity log…</span>
                </div>
              ) : activityLog.length === 0 ? (
                <p className="text-[12px] text-[var(--ink-muted)]">No recent activity recorded yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-[260px] overflow-y-auto">
                  {activityLog.slice(0, 15).map((entry) => {
                    const isDenied =
                      entry.status === 'denied' ||
                      entry.status === 'blocked' ||
                      entry.status === 'rejected' ||
                      entry.status === 'error';
                    const isPending = entry.status === 'pending';
                    return (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-[var(--ink-primary)]">
                            {entry.tool}
                          </p>
                          {entry.path && (
                            <p className="truncate text-[11px] text-[var(--ink-muted)]">
                              {entry.path}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {typeof entry.durationMs === 'number' && (
                            <span className="text-[10.5px] text-[var(--ink-muted)]">
                              {Math.round(entry.durationMs)}ms
                            </span>
                          )}
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                              isDenied
                                ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                : isPending
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                            }`}
                          >
                            {entry.status}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    );
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!settings.useAgentServer) return;
    const base = settings.agentServerUrl;
    const token = settings.deviceToken;
    void apiListNotes(base, token).then(setWsNotes).catch(() => {});
    void apiListWorkspaceTasks(base, token).then(setWsTasks).catch(() => {});
    void apiListRoutines(base, token).then(setWsRoutines).catch(() => {});
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, activeTab]);

  const handleWsCreateNote = async (input: { kind: 'note' | 'idea'; title: string; body: string; tags: string[] }) => {
    if (settings.useAgentServer) {
      try {
        const created = await apiCreateNote(settings.agentServerUrl, settings.deviceToken, input);
        setWsNotes((prev) => [created, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsNotes((prev) => [
      { id: `local-${now}`, ...input, pinned: false, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsUpdateNote = async (id: string, patch: Partial<Pick<WorkspaceNote, 'kind' | 'title' | 'body' | 'tags' | 'pinned'>>) => {
    setWsNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)));
    if (settings.useAgentServer && !id.startsWith('local-')) {
      void apiUpdateNote(settings.agentServerUrl, settings.deviceToken, id, patch).catch(() => {});
    }
  };

  const handleWsDeleteNote = async (note: WorkspaceNote) => {
    setWsNotes((prev) => prev.filter((n) => n.id !== note.id));
    if (settings.useAgentServer && !note.id.startsWith('local-')) {
      void apiDeleteNote(settings.agentServerUrl, settings.deviceToken, note.id).catch(() => {});
    }
  };

  const handleWsPromoteNote = async (note: WorkspaceNote) => {
    if (settings.useAgentServer && !note.id.startsWith('local-')) {
      try {
        const task = await apiPromoteNote(settings.agentServerUrl, settings.deviceToken, note.id);
        setWsTasks((prev) => [task, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsTasks((prev) => [
      { id: `local-task-${now}`, title: note.title, done: false, priority: 'med', dueDate: null, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsCreateTask = async (input: { title: string; priority: 'low' | 'med' | 'high'; dueDate: string | null }) => {
    if (settings.useAgentServer) {
      try {
        const created = await apiCreateWorkspaceTask(settings.agentServerUrl, settings.deviceToken, input);
        setWsTasks((prev) => [created, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsTasks((prev) => [
      { id: `local-task-${now}`, ...input, done: false, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsUpdateTask = async (id: string, patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>) => {
    setWsTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t)));
    if (settings.useAgentServer && !id.startsWith('local-')) {
      void apiUpdateWorkspaceTask(settings.agentServerUrl, settings.deviceToken, id, patch).catch(() => {});
    }
  };

  const handleWsDeleteTask = async (task: WorkspaceTaskItem) => {
    setWsTasks((prev) => prev.filter((t) => t.id !== task.id));
    if (settings.useAgentServer && !task.id.startsWith('local-')) {
      void apiDeleteWorkspaceTask(settings.agentServerUrl, settings.deviceToken, task.id).catch(() => {});
    }
  };

  const lastMessage = activeThread?.messages[activeThread.messages.length - 1];
  const hasPendingApproval =
    Boolean(lastMessage?.cards?.some((c) => c.type === 'approval')) ||
    proactiveFeed.some((item) => item.status === 'active' && Boolean(item.actionId));

  const mascotState: MascotState = killSwitchActive
    ? 'sleeping'
    : !hardware.connected
      ? 'offline'
      : hasPendingApproval
        ? 'approval'
        : transientMood === 'launching'
          ? 'launching'
          : isStreaming || isGeneratingImage
            ? 'typing'
            : transientMood === 'happy'
              ? 'happy'
              : 'idle';

  return (
    <div className="min-h-[100dvh] w-full bg-[var(--bg-canvas)] text-[var(--ink-primary)] flex justify-center">
      <div className="relative flex h-[100dvh] w-full max-w-[430px] flex-col overflow-hidden bg-[var(--bg-canvas)]">
        <AnimatePresence mode="wait" initial={false}>
          {showSettings ? (
            <motion.div
              key="settings"
              initial={{ x: '100%', opacity: 0.9 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: '100%', opacity: 0.9 }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="flex flex-1 flex-col min-h-0 overflow-y-auto"
            >
              <SettingsView
                settings={settings}
                hardware={hardware}
                models={models}
                onUpdateSettings={updateSettings}
                onUpdateHardware={updateHardware}
                onUpdateModels={setModels}
                onBack={() => setShowSettings(false)}
              />
            </motion.div>
          ) : (
            <motion.div
              key="main"
              initial={{ x: '-16%', opacity: 0.85 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: '-16%', opacity: 0.85 }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="flex flex-1 flex-col min-h-0"
            >
              {activeTab === 'chat' ? (
                <ChatView
                  messages={activeThread?.messages ?? []}
                  settings={settings}
                  hardware={hardware}
                  mascotState={mascotState}
                  isStreaming={isStreaming && streamingThreadId === activeThread?.id}
                  isGeneratingImage={isGeneratingImage}
                  liveTokensPerSec={liveTokensPerSec}
                  killSwitchActive={killSwitchActive}
                  ttsEnabled={ttsEnabled}
                  lastResponseMs={lastResponseMs}
                  onOpenSidebar={() => setSidebarOpen(true)}
                  onOpenSettings={() => setActiveTab('settings')}
                  onToggleKillSwitch={handleToggleKillSwitch}
                  onToggleTts={() => setTtsEnabled((prev) => !prev)}
                  onSendMessage={(text, images, forceImagine) =>
                    void handleSendMessage(text, images, forceImagine)
                  }
                  onStopStreaming={handleStopStreaming}
                  onQuickAction={handleQuickAction}
                  onSaveToTasks={handleSaveToTasks}
                  onSaveToNotebook={handleSaveToNotebook}
                  onApprovalDecision={handleApprovalDecision}
                />
              ) : activeTab === 'notebook' ? (
                <NotesView
                  notes={wsNotes}
                  onCreate={handleWsCreateNote}
                  onUpdate={handleWsUpdateNote}
                  onDelete={handleWsDeleteNote}
                  onUndoDelete={async (n) => handleWsCreateNote({ kind: n.kind, title: n.title, body: n.body, tags: n.tags })}
                  onPromoteToTask={handleWsPromoteNote}
                />
              ) : activeTab === 'tasks' ? (
                <TasksView
                  tasks={wsTasks}
                  onCreate={handleWsCreateTask}
                  onUpdate={handleWsUpdateTask}
                  onDelete={handleWsDeleteTask}
                  onUndoDelete={async (t) => handleWsCreateTask({ title: t.title, priority: t.priority, dueDate: t.dueDate })}
                />
              ) : activeTab === 'settings' ? (
                <div className="flex flex-1 flex-col min-h-0 overflow-y-auto">
                  <SettingsView
                    settings={settings}
                    hardware={hardware}
                    models={models}
                    onUpdateSettings={updateSettings}
                    onUpdateHardware={updateHardware}
                    onUpdateModels={setModels}
                    onBack={() => setActiveTab('chat')}
                  />
                </div>
              ) : (
                renderSecondaryTab()
              )}

              <BottomDock
                activeTab={activeTab}
                onSelectTab={(tab) => {
                  setShowSettings(false);
                  setActiveTab(tab);
                }}
                host={settings.host}
                connected={hardware.connected}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          notes={wsNotes}
          tasks={wsTasks}
          routines={wsRoutines}
          onNavigate={(tab) => {
            setShowSettings(false);
            setActiveTab(tab);
          }}
          onRunRoutine={(name) => {
            void apiRunRoutine(settings.agentServerUrl, settings.deviceToken, name).catch(() => {});
          }}
          onToggleLive={() => {
            if (window.mochiDesktop) void window.mochiDesktop.toggleLiveBar();
          }}
        />

        <SidebarDrawer
          open={sidebarOpen}
          threads={threads}
          activeThreadId={activeThreadId}
          localHistoryEnabled={settings.localHistory}
          onClose={() => setSidebarOpen(false)}
          onSelectThread={(id) => {
            setActiveThreadId(id);
            setActiveTab('chat');
          }}
          onNewChat={handleNewChat}
          onDeleteThread={handleDeleteThread}
        />
      </div>
    </div>
  );
}
