import React, { useEffect, useRef, useState } from 'react';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  DockTab,
  HardwareStats,
  OllamaModel,
  QuickAction,
} from './types';
import {
  DEFAULT_HARDWARE_STATS,
  DEFAULT_MODELS,
  DEFAULT_SETTINGS,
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
import { Sidebar } from './components/Sidebar';
import { TodayPanel } from './components/TodayPanel';
import { dueNow } from './lib/dueDates';
import { SidebarDrawer } from './components/SidebarDrawer';
import { BottomDock } from './components/BottomDock';
import { NotesView } from './components/NotesView';
import { TasksView } from './components/TasksView';
import { CommandPalette } from './components/CommandPalette';
import { type MascotState } from './components/MuseAvatar';
import type { NotebookEntry } from './components/LiveCards';
import { SecondaryTab } from './components/SecondaryTab';
import { useWorkspace } from './hooks/useWorkspace';
import {
  CLEAN_INITIAL_THREAD,
  INITIAL_NOTEBOOK,
  INITIAL_TASKS,
  NOTEBOOK_STORAGE_KEY,
  START_THREAD,
  TASKS_STORAGE_KEY,
  loadPersistedList,
  loadServerThreadMap,
  savePersistedList,
  saveServerThreadMap,
  type LocalTaskItem,
} from './lib/localData';
import { apiRunRoutine } from './lib/workspaceClient';

/** Placeholder titles, replaced by the first message. The older ones are still in saved history. */
const UNTITLED = new Set(['New chat', 'New Chat', 'New Local Chat']);

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [hardware, setHardware] = useState<HardwareStats>(DEFAULT_HARDWARE_STATS);
  const [models, setModels] = useState<OllamaModel[]>(DEFAULT_MODELS);
  const [threads, setThreads] = useState<ChatThread[]>([START_THREAD]);
  const [activeThreadId, setActiveThreadId] = useState<string>(START_THREAD.id);
  const [activeTab, setActiveTab] = useState<DockTab>('chat');
  const [showSettings, setShowSettings] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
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
  const [isLive, setIsLive] = useState(false);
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

  const {
    wsNotes,
    wsTasks,
    wsRoutines,
    handleWsCreateNote,
    handleWsUpdateNote,
    handleWsDeleteNote,
    handleWsPromoteNote,
    handleWsCreateTask,
    handleWsUpdateTask,
    handleWsDeleteTask,
  } = useWorkspace(settings, activeTab);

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
        const serverModel = res.ok ? res.model : undefined;
        if (serverModel) {
          // Compares with the current model, so picking one in Settings doesn't need to rerun this check.
          setSettings((prev) => (prev.model === serverModel ? prev : { ...prev, model: serverModel }));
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
        activeThread.messages.length <= 1 && UNTITLED.has(activeThread.title)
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
      activeThread.messages.length <= 1 && UNTITLED.has(activeThread.title)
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
    const empty = threads.find((t) => !t.messages.some((m) => m.role === 'user'));
    if (empty) {
      setActiveThreadId(empty.id);
      setActiveTab('chat');
      return;
    }
    const newThread: ChatThread = {
      id: `thread-${Date.now()}`,
      title: 'New chat',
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
          title: 'New chat',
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

  const selectTab = (tab: DockTab) => {
    setShowSettings(false);
    setActiveTab(tab);
  };

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <Sidebar
        activeTab={showSettings ? 'settings' : activeTab}
        onSelectTab={selectTab}
        threads={threads}
        activeThreadId={activeThreadId}
        onSelectThread={(id) => {
          setActiveThreadId(id);
          selectTab('chat');
        }}
        onNewChat={handleNewChat}
        onDeleteThread={handleDeleteThread}
        mascotState={isLive ? 'listening' : mascotState}
        connected={hardware.connected}
      />
      <div className="relative flex min-w-0 flex-1 flex-col">
          {showSettings ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <SettingsView
                settings={settings}
                hardware={hardware}
                models={models}
                onUpdateSettings={updateSettings}
                onUpdateHardware={updateHardware}
                onUpdateModels={setModels}
              />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {activeTab === 'chat' ? (
                <ChatView
                  threadTitle={activeThread?.title ?? ''}
                  dueTasks={dueNow(wsTasks)}
                  isLive={isLive}
                  onLiveChange={setIsLive}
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
                <div className="flex min-h-0 flex-1 flex-col">
                  <SettingsView
                    settings={settings}
                    hardware={hardware}
                    models={models}
                    onUpdateSettings={updateSettings}
                    onUpdateHardware={updateHardware}
                    onUpdateModels={setModels}
                  />
                </div>
              ) : (
                <SecondaryTab
                  activeTab={activeTab}
                  activityLoading={activityLoading}
                  activityLog={activityLog}
                  docInputRef={docInputRef}
                  docStatus={docStatus}
                  goals={goals}
                  handleAddGoal={handleAddGoal}
                  handleAddReminder={handleAddReminder}
                  handleDeleteGoal={handleDeleteGoal}
                  handleDeleteReminder={handleDeleteReminder}
                  handleProactiveAction={handleProactiveAction}
                  handleRefreshActivity={handleRefreshActivity}
                  handleRunBriefing={handleRunBriefing}
                  handleSaveToNotebook={handleSaveToNotebook}
                  handleSaveToTasks={handleSaveToTasks}
                  handleScanCalendar={handleScanCalendar}
                  handleSendMessage={handleSendMessage}
                  handleToggleGoalStep={handleToggleGoalStep}
                  handleUploadDocFile={handleUploadDocFile}
                  hardware={hardware}
                  mascotState={mascotState}
                  newGoalSteps={newGoalSteps}
                  newGoalTitle={newGoalTitle}
                  newReminderMinutes={newReminderMinutes}
                  newReminderRepeat={newReminderRepeat}
                  newReminderTitle={newReminderTitle}
                  notebook={notebook}
                  proactiveBusy={proactiveBusy}
                  proactiveError={proactiveError}
                  proactiveFeed={proactiveFeed}
                  proactiveLoading={proactiveLoading}
                  reminders={reminders}
                  setActiveTab={setActiveTab}
                  setNewGoalSteps={setNewGoalSteps}
                  setNewGoalTitle={setNewGoalTitle}
                  setNewReminderMinutes={setNewReminderMinutes}
                  setNewReminderRepeat={setNewReminderRepeat}
                  setNewReminderTitle={setNewReminderTitle}
                  setShowGoalForm={setShowGoalForm}
                  setShowReminderForm={setShowReminderForm}
                  setShowSettings={setShowSettings}
                  setTasks={setTasks}
                  settings={settings}
                  showGoalForm={showGoalForm}
                  showReminderForm={showReminderForm}
                  tasks={tasks}
                />
              )}

              <BottomDock
                activeTab={activeTab}
                onSelectTab={selectTab}
              />
            </div>
          )}

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          notes={wsNotes}
          tasks={wsTasks}
          routines={wsRoutines}
          onNavigate={selectTab}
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
      {activeTab === 'chat' && !showSettings && (
        <TodayPanel
          tasks={wsTasks}
          notes={wsNotes}
          onToggleTask={(t) => void handleWsUpdateTask(t.id, { done: !t.done })}
          onOpenTasks={() => selectTab('tasks')}
          onOpenNotes={() => selectTab('notebook')}
        />
      )}
    </div>
  );
}
