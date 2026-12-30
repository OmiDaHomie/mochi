import { useEffect, useRef, useState } from 'react';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  ConnectionStatus,
  DockTab,
  QuickAction,
} from './types';
import { DEFAULT_SETTINGS } from './lib/demoData';
import { loadSettings, loadThreads, saveSettings, saveThreads } from './lib/storage';
import { streamChat, testConnection } from './lib/ollama';
import { generateImage, parseImaginePrompt } from './lib/imageGen';
import { parseMuseReply } from './lib/cardProtocol';
import {
  checkServerHealth,
  deleteServerThread,
  fetchServerThread,
  fetchServerThreads,
  resetServerKill,
  respondToApproval,
  speakLocalText,
  stopAgentRun,
  streamAgentChat,
  warmServerModel,
  triggerServerKill,
} from './lib/agentClient';
import { mergeThreads, withServerMessages } from './lib/threadSync';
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
import { NoticeStack, type Notice } from './components/NoticeStack';
import { useLiveEvents } from './hooks/useLiveEvents';
import { useWorkspace } from './hooks/useWorkspace';
import { START_THREAD, loadServerThreadMap, saveServerThreadMap } from './lib/localData';
import { apiRunRoutine } from './lib/workspaceClient';

/** Placeholder titles, replaced by the first message. The older ones are still in saved history. */
const UNTITLED = new Set(['New chat', 'New Chat', 'New Local Chat']);

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [connection, setConnection] = useState<ConnectionStatus>({ connected: true, pingMs: null });
  const [threads, setThreads] = useState<ChatThread[]>([START_THREAD]);
  const [activeThreadId, setActiveThreadId] = useState<string>(START_THREAD.id);
  const [activeTab, setActiveTab] = useState<DockTab>('chat');
  const [showSettings, setShowSettings] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingThreadId, setStreamingThreadId] = useState<string | null>(null);
  /** The model is loading, so the reply takes a few seconds longer. */
  const [isWaking, setIsWaking] = useState(false);
  const warmedAtRef = useRef(0);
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
  const [notices, setNotices] = useState<Notice[]>([]);
  /** Goes up when something may have changed on the server: chats, tasks, reminders. */
  const [syncCount, setSyncCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  const {
    wsNotes,
    wsTasks,
    wsRoutines,
    wsReminders,
    handleWsCreateNote,
    handleWsUpdateNote,
    handleWsDeleteNote,
    handleWsPromoteNote,
    handleWsCreateTask,
    handleWsUpdateTask,
    handleWsDeleteTask,
    handleWsDeleteReminder,
  } = useWorkspace(settings, `${activeTab} ${syncCount}`);

  const addNotice = (notice: Omit<Notice, 'id'>) =>
    setNotices((prev) => [...prev.slice(-3), { ...notice, id: `${Date.now()}-${Math.random()}` }]);

  useLiveEvents(settings, {
    onLive: setIsLive,
    onKill: (active) => {
      setKillSwitchActive(active);
      if (active) endReplyHere();
    },
    onNotify: (notice) => {
      // The desktop app shows its own Windows notification.
      if (!window.mochiDesktop) addNotice(notice);
      setSyncCount((n) => n + 1);
    },
  });

  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);
  /** The server's last change to each chat, as of our last look. */
  const syncedRef = useRef<Record<string, number>>({});
  const busyRef = useRef(false);
  const savedCountRef = useRef(0);
  const serverThreadIdsRef = useRef<Record<string, string>>(loadServerThreadMap());
  const deletedThreadsRef = useRef<Set<string>>(new Set());
  const activeThreadIdRef = useRef(activeThreadId);
  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  // Hydrate persisted settings, and chat threads from IndexedDB
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [savedSettings, savedThreads] = await Promise.all([loadSettings(), loadThreads()]);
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
        setConnection((prev) => ({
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
        setConnection((prev) => ({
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

  useEffect(() => {
    busyRef.current = isStreaming;
  }, [isStreaming]);

  // Look again when the app comes back to the front, since another device may have been used meanwhile
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') setSyncCount((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Bring the chats in line with the server's
  useEffect(() => {
    if (!hydrated || !settings.useAgentServer || !settings.agentServerUrl.trim()) return;
    let active = true;
    const { agentServerUrl, deviceToken } = settings;
    void (async () => {
      // While a reply is being written this device is ahead. The end of the reply starts another look.
      if (busyRef.current) return;
      const summaries = await fetchServerThreads(agentServerUrl, deviceToken);
      if (!active || summaries.length === 0) return;
      const changed = summaries.slice(0, 10).filter((s) => syncedRef.current[s.id] !== s.updated_at);
      const details = (
        await Promise.all(changed.map((s) => fetchServerThread(agentServerUrl, deviceToken, s.id).catch(() => null)))
      ).filter((d) => d !== null);
      if (!active || busyRef.current) return;
      for (const d of details) syncedRef.current[d.id] = d.updated_at;
      const visible = summaries.filter((s) => !deletedThreadsRef.current.has(s.id));
      setThreads((local) => {
        const serverIds = serverThreadIdsRef.current;
        const merged = mergeThreads({
          local,
          summaries: visible,
          details,
          serverIds,
          activeId: activeThreadIdRef.current,
        });
        // Remembered, so that a chat deleted on one device also goes away on the others.
        const known = new Set(Object.values(serverIds));
        const added = Object.fromEntries(visible.filter((s) => !known.has(s.id)).map((s) => [s.id, s.id]));
        serverThreadIdsRef.current = { ...serverIds, ...added };
        saveServerThreadMap(serverThreadIdsRef.current);
        return merged.length > 0 ? merged : local;
      });
    })().catch(() => {
      // Server offline, so keep what is here
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only these settings matter
  }, [hydrated, syncCount, settings.useAgentServer, settings.agentServerUrl, settings.deviceToken]);

  // The open chat can disappear in a sync. Then the most recent one opens.
  useEffect(() => {
    if (threads.length > 0 && !threads.some((t) => t.id === activeThreadId)) setActiveThreadId(threads[0].id);
  }, [threads, activeThreadId]);

  // Older chats are only listed until someone opens them
  const openUnloaded = threads.find((t) => t.id === activeThreadId)?.unloaded ? activeThreadId : null;
  useEffect(() => {
    if (!openUnloaded || !settings.useAgentServer) return;
    const serverId = serverThreadIdsRef.current[openUnloaded] ?? openUnloaded;
    void fetchServerThread(settings.agentServerUrl, settings.deviceToken, serverId)
      .then((d) =>
        setThreads((prev) =>
          prev.map((t) => (t.id === openUnloaded ? { ...t, messages: withServerMessages(t, d), unloaded: undefined } : t)),
        ),
      )
      .catch(() => {});
  }, [openUnloaded, syncCount, settings.useAgentServer, settings.agentServerUrl, settings.deviceToken]);

  // Persist settings
  useEffect(() => {
    if (!hydrated) return;
    void saveSettings(settings);
  }, [settings, hydrated]);

  // Apply flavour theme attribute to document root
  useEffect(() => {
    document.documentElement.dataset.flavour = settings.flavour || 'strawberry';
  }, [settings.flavour]);

  // Save chats when a message is added and when a reply is finished, not for every word of it
  useEffect(() => {
    if (!hydrated || !settings.localHistory) return;
    const count = threads.reduce((n, t) => n + t.messages.length, threads.length);
    if (isStreaming && count === savedCountRef.current) return;
    savedCountRef.current = count;
    void saveThreads(threads);
  }, [threads, isStreaming, settings.localHistory, hydrated]);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? threads[0];

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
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

  /** Stops showing the reply. The PC is told separately. */
  const endReplyHere = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    runIdRef.current = null;
    setIsStreaming(false);
    setStreamingThreadId(null);
    setIsGeneratingImage(false);
    setLiveTokensPerSec(null);
  };

  const handleStopStreaming = () => {
    if (settings.useAgentServer && runIdRef.current) {
      void stopAgentRun(settings.agentServerUrl, settings.deviceToken, runIdRef.current).catch(() => {});
    }
    endReplyHere();
  };

  // Called while a message is being written. Once in a while is enough to keep the model loaded.
  const handleCompose = () => {
    if (!settings.useAgentServer || Date.now() - warmedAtRef.current < 30_000) return;
    warmedAtRef.current = Date.now();
    void warmServerModel(settings.agentServerUrl, settings.deviceToken).catch(() => {});
  };

  const newRunId = () => (runIdRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const handleToggleKillSwitch = () => {
    const stop = !killSwitchActive;
    if (stop) endReplyHere();
    setKillSwitchActive(stop);
    if (!settings.useAgentServer) return;
    const { agentServerUrl, deviceToken } = settings;
    void (stop ? triggerServerKill(agentServerUrl, deviceToken) : resetServerKill(agentServerUrl, deviceToken)).catch(() => {
      setKillSwitchActive(!stop);
      addNotice({
        title: stop ? 'Mochi was not stopped' : 'Mochi is still stopped',
        message: `Your PC did not answer.${stop ? ' On the PC, press Ctrl+Shift+K.' : ''}`,
      });
    });
  };

  const handleSendMessage = async (text: string, images?: string[], forceImagine = false) => {
    if (!activeThread || activeThread.unloaded || isStreaming || isGeneratingImage) return;
    const threadId = activeThread.id;

    const parsedImagine = parseImaginePrompt(text);
    const imaginePrompt = parsedImagine ?? (forceImagine ? text.trim() : null);

    if (imaginePrompt) {
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: parsedImagine ? text : `/imagine ${imaginePrompt}`,
        timestamp: Date.now(),
        localOnly: true,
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
          localOnly: true,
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
            localOnly: true,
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
    setIsWaking(false);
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
          // The same id here and there, so a chat whose connection drops is still recognised afterwards.
          threadId: serverThreadIdsRef.current[threadId] ?? (threadId === 'thread-welcome' ? undefined : threadId),
          runId: newRunId(),
          text,
          images: images?.map((img) => img.replace(/^data:image\/[^;]+;base64,/, '')),
          signal: controller.signal,
          onWaking: setIsWaking,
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
        const problem = err instanceof Error && err.name !== 'AbortError' ? err.message : null;
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => {
            if (m.id !== assistantId) return m;
            // A reply that broke off keeps what it said, with the reason under it. A lost connection (TypeError)
            // is left out, because Mochi carries on without it and the rest arrives with the next sync.
            if (m.content) return problem && !(err instanceof TypeError) ? { ...m, content: `${m.content}\n\n${problem}` } : m;
            return { ...m, content: problem ?? 'Generation stopped.' };
          })
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          runIdRef.current = null;
          setIsStreaming(false);
          setStreamingThreadId(null);
          flashMood('happy', 2600);
          // The reply may have added a task, a note or a reminder.
          setSyncCount((n) => n + 1);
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

    } catch (err) {
      updateThreadMessages(threadId, (prev) =>
        prev.map((m) =>
          m.id === assistantId && !m.content
            ? { ...m, content: controller.signal.aborted ? 'Generation stopped.' : (err as Error).message }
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

  const handleSaveToTasks = (items: Array<{ text: string; done?: boolean }>) => {
    void (async () => {
      // One at a time and from the end, so the list keeps its order with the first item on top.
      for (const it of [...items].reverse()) {
        await handleWsCreateTask({ title: it.text, done: Boolean(it.done), priority: 'med', dueDate: null });
      }
    })();
  };

  const handleSaveToNotebook = (entry: { title: string; summary: string }) =>
    void handleWsCreateNote({ kind: 'note', title: entry.title, body: entry.summary, tags: [] });

  const handleApprovalDecision = (approvalId: string, approved: boolean, action: string) => {
    if (!settings.useAgentServer || !activeThread) {
      void handleSendMessage(approved ? `Approved: ${action}` : `Not now for: ${action}`);
      return;
    }

    const threadId = activeThread.id;
    const markCard = (decided?: 'approved' | 'denied') =>
      updateThreadMessages(threadId, (prev) =>
        prev.map((m) => ({
          ...m,
          cards: m.cards?.map((c) => (c.type === 'approval' && c.id === approvalId ? { ...c, decided } : c)),
        })),
      );
    markCard(approved ? 'approved' : 'denied');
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
    setIsWaking(false);
    if (approved) {
      flashMood('launching', 2200);
    }

    void respondToApproval({
      url: settings.agentServerUrl,
      token: settings.deviceToken,
      approvalId,
      approve: approved,
      runId: newRunId(),
      signal: controller.signal,
      onWaking: setIsWaking,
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
        // A connection that never got through leaves the question open.
        if (err instanceof TypeError) markCard(undefined);
        const errMsg =
          err instanceof Error && err.name === 'AbortError' ? 'Stopped.' : err instanceof Error ? `Approval response failed: ${err.message}` : 'Approval failed.';
        updateThreadMessages(threadId, (prev) =>
          prev.map((m) => (m.id === assistantId && !m.content ? { ...m, content: errMsg } : m))
        );
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null;
          runIdRef.current = null;
          setIsStreaming(false);
          setStreamingThreadId(null);
          setSyncCount((n) => n + 1);
          if (approved) {
            flashMood('happy', 2600);
          }
        }
      });
  };

  const handleNewChat = () => {
    const empty = threads.find((t) => !t.unloaded && !t.messages.some((m) => m.role === 'user'));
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
    if (streamingThreadId === threadId) handleStopStreaming();

    const serverId = serverThreadIdsRef.current[threadId] ?? threadId;
    deletedThreadsRef.current.add(serverId);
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
    lastMessage?.cards?.some((c) => c.type === 'approval' && !c.decided) ?? false;

  const mascotState: MascotState = killSwitchActive
    ? 'sleeping'
    : !connection.connected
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
        connected={connection.connected}
      />
      <div className="relative flex min-w-0 flex-1 flex-col">
          {showSettings ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <SettingsView
                settings={settings}
                connection={connection}
                onUpdateSettings={updateSettings}
                onConnection={setConnection}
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
                  loading={Boolean(activeThread?.unloaded)}
                  messages={activeThread?.messages ?? []}
                  settings={settings}
                  mascotState={mascotState}
                  isStreaming={isStreaming && streamingThreadId === activeThread?.id}
                  isWaking={isWaking}
                  onCompose={handleCompose}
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
                  reminders={wsReminders}
                  onDeleteReminder={(id) => void handleWsDeleteReminder(id)}
                  onCreate={handleWsCreateTask}
                  onUpdate={handleWsUpdateTask}
                  onDelete={handleWsDeleteTask}
                  onUndoDelete={async (t) => handleWsCreateTask({ title: t.title, priority: t.priority, dueDate: t.dueDate })}
                />
              ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                  <SettingsView
                    settings={settings}
                    connection={connection}
                    onUpdateSettings={updateSettings}
                    onConnection={setConnection}
                  />
                </div>
              )}

              <BottomDock
                activeTab={activeTab}
                onSelectTab={selectTab}
              />
            </div>
          )}

        <NoticeStack notices={notices} onDismiss={(id) => setNotices((prev) => prev.filter((n) => n.id !== id))} />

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
