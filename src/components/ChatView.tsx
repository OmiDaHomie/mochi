import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  Calendar,
  Cpu,
  FolderOpen,
  Image as ImageIcon,
  Menu,
  Play,
  Plus,
  Square,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import type { AppSettings, ChatMessage, HardwareStats, QuickAction } from '../types';
import { BRAND } from '../brand';
import { MuseAvatar, type MascotState } from './MuseAvatar';
import { GeneratedImageCard, JapanAlbumCard, KyotoMapCard } from './RichCards';
import { LiveCards, type NotebookEntry } from './LiveCards';
import { HomeStart } from './HomeStart';
import { iconButton } from './ui';
import type { WorkspaceTaskItem } from '../lib/workspaceClient';

interface ChatViewProps {
  threadTitle: string;
  dueTasks: WorkspaceTaskItem[];
  isLive: boolean;
  onLiveChange: (live: boolean) => void;
  messages: ChatMessage[];
  settings: AppSettings;
  hardware: HardwareStats;
  mascotState: MascotState;
  isStreaming: boolean;
  isGeneratingImage: boolean;
  liveTokensPerSec: number | null;
  killSwitchActive: boolean;
  ttsEnabled: boolean;
  lastResponseMs: number | null;
  onOpenSidebar: () => void;
  onToggleKillSwitch: () => void;
  onToggleTts: () => void;
  onSendMessage: (text: string, images?: string[], forceImagine?: boolean) => void;
  onStopStreaming: () => void;
  onQuickAction: (action: QuickAction) => void;
  onSaveToTasks: (items: Array<{ text: string; done?: boolean }>, title: string) => void;
  onSaveToNotebook: (entry: NotebookEntry) => void;
  onApprovalDecision: (id: string, approved: boolean, action: string) => void;
}

function renderChipIcon(icon: string, action: QuickAction['action']): React.ReactNode {
  if (action === 'plan-itinerary') {
    return (
      <span className="inline-flex h-4 w-4 items-center justify-center text-[var(--accent)]" aria-hidden="true">
        <Calendar className="h-3.5 w-3.5" strokeWidth={2.2} />
      </span>
    );
  }
  if (action === 'check-folder') {
    return (
      <span className="inline-flex h-4 w-4 items-center justify-center text-[var(--ok)]" aria-hidden="true">
        <FolderOpen className="h-3.5 w-3.5" strokeWidth={2.2} />
      </span>
    );
  }
  if (action === 'hardware-stats') {
    return (
      <span className="inline-flex h-4 w-4 items-center justify-center text-[var(--ink-muted)]" aria-hidden="true">
        <Cpu className="h-3.5 w-3.5" strokeWidth={2.1} />
      </span>
    );
  }
  return <span aria-hidden="true">{icon}</span>;
}

const sendButton =
  'grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] transition-opacity hover:opacity-90 disabled:opacity-60';

const STATUS: Record<MascotState, string> = {
  idle: 'Ready',
  happy: 'Ready',
  thinking: 'Thinking',
  typing: 'Thinking',
  launching: 'Working on your PC',
  listening: 'Listening',
  approval: 'Needs your answer',
  sleeping: 'Stopped',
  offline: 'Home PC offline',
};

export const ChatView: React.FC<ChatViewProps> = ({
  threadTitle,
  dueTasks,
  isLive,
  onLiveChange,
  messages,
  settings,
  hardware,
  mascotState,
  isStreaming,
  isGeneratingImage,
  liveTokensPerSec,
  killSwitchActive,
  ttsEnabled,
  lastResponseMs,
  onOpenSidebar,
  onToggleKillSwitch,
  onToggleTts,
  onSendMessage,
  onStopStreaming,
  onQuickAction,
  onSaveToTasks,
  onSaveToNotebook,
  onApprovalDecision,
}) => {
  const [input, setInput] = useState('');
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  const [imagineMode, setImagineMode] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const addRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (msg: string, durationMs = 2800) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
  };

  useEffect(() => {
    listEndRef.current?.scrollIntoView({
      behavior: isStreaming || isGeneratingImage ? 'auto' : 'smooth',
    });
  }, [messages, isStreaming, isGeneratingImage]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Keep "Go Live" button synced in real time with Alt+Space, x, and double-Esc via overlay SSE
  useEffect(() => {
    const isLocalServed =
      typeof window !== 'undefined' &&
      (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
    if (!settings.useAgentServer && !isLocalServed) return;

    const base = (settings.agentServerUrl?.trim() || window.location.origin).replace(/\/+$/, '');
    let cancelled = false;
    let reconnectTimer: number | null = null;
    let activeCtrl: AbortController | null = null;

    const connect = async () => {
      if (cancelled) return;
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      try {
        const res = await fetch(`${base}/pc/overlay/stream`, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            ...(settings.deviceToken?.trim()
              ? { Authorization: `Bearer ${settings.deviceToken.trim()}` }
              : {}),
          },
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLine = frame
              .split(/\r?\n/)
              .find((l) => l.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const ev = JSON.parse(dataLine.slice(5).trim()) as {
                kind?: string;
                active?: boolean;
              };
              if (ev.kind === 'live_mode' && typeof ev.active === 'boolean') {
                onLiveChange(ev.active);
              }
            } catch {
              // Ignore malformed SSE frame
            }
          }
        }
      } catch {
        // Ignore abort / transient offline disconnect
      } finally {
        if (activeCtrl === ctrl) activeCtrl = null;
        if (!cancelled) {
          reconnectTimer = window.setTimeout(() => void connect(), 3000);
        }
      }
    };

    const syncLiveConfig = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`${base}/pc/live/config`, {
          method: 'GET',
          headers: {
            ...(settings.deviceToken?.trim()
              ? { Authorization: `Bearer ${settings.deviceToken.trim()}` }
              : {}),
          },
        });
        if (!res.ok) return;
        const cfg = (await res.json().catch(() => null)) as { active?: boolean } | null;
        if (!cancelled && cfg && typeof cfg.active === 'boolean') {
          onLiveChange(cfg.active);
        }
      } catch {
        // Offline / transient
      }
    };

    const onFocus = () => void syncLiveConfig();
    window.addEventListener('focus', onFocus);
    void syncLiveConfig();
    void connect();

    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      activeCtrl?.abort();
    };
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, onLiveChange]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && attachedImages.length === 0) || isStreaming || isGeneratingImage) return;
    onSendMessage(
      trimmed || 'Analyze this image.',
      attachedImages.length > 0 ? attachedImages : undefined,
      imagineMode
    );
    setInput('');
    setAttachedImages([]);
  };

  const handleAttachClick = () => {
    if (!settings.visionEnabled) {
      showToast('To talk about photos, turn on vision in Settings, under Model');
    }
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedImages((prev) => [...prev.slice(-2), reader.result as string]);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleToggleLive = async () => {
    if (liveBusy) return;
    const base = (settings.agentServerUrl?.trim() || window.location.origin).replace(/\/+$/, '');
    const nextActive = !isLive;
    setLiveBusy(true);
    try {
      const res = await fetch(`${base}/pc/live/toggle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.deviceToken?.trim()
            ? { Authorization: `Bearer ${settings.deviceToken.trim()}` }
            : {}),
        },
        body: JSON.stringify({ active: nextActive }),
      });

      const rawText = await res.text();
      let data: { ok?: boolean; active?: boolean; error?: string } = {};
      try {
        data = rawText ? (JSON.parse(rawText) as typeof data) : {};
      } catch {
        data = {};
      }

      if (!res.ok) {
        const detail = data.error || rawText.trim() || res.statusText || 'Request failed';
        showToast(`Mochi Live error (HTTP ${res.status}): ${detail}`, 4200);
        return;
      }

      const activeNow = Boolean(data.active);
      onLiveChange(activeNow);
      showToast(
        activeNow ? 'Mochi is listening. Use the top bar or Alt+Space' : 'Mochi stopped listening',
        3600
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      showToast(`Could not toggle Mochi Live (${msg}).`, 4200);
    } finally {
      setLiveBusy(false);
    }
  };

  useEffect(() => {
    if (!addOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !addRef.current?.contains(e.target as Node)) setAddOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [addOpen]);

  const canSend = input.trim().length > 0 || attachedImages.length > 0;
  const mood: MascotState = isLive ? 'listening' : mascotState;
  const isNewChat = !messages.some((m) => m.role === 'user');
  const busy = isStreaming || isGeneratingImage || isLive || mascotState === 'approval';
  const status = STATUS[mood];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b border-[var(--border-soft)] px-2 pb-2 pt-[max(8px,env(safe-area-inset-top))] pc:px-6 pc:py-3">
        <button type="button" onClick={onOpenSidebar} aria-label="Open chats" className={`${iconButton} pc:hidden`}>
          <Menu className="h-5 w-5" strokeWidth={1.6} />
        </button>
        {!isNewChat && <MuseAvatar scale={1.5} state={mood} className="mr-2 -translate-y-[3px] pc:hidden" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-medium leading-5">
            <span className="pc:hidden">{BRAND.name}</span>
            <span className="hidden pc:inline">{isNewChat ? 'New chat' : threadTitle}</span>
          </p>
          <p role="status" className="truncate text-[14px] leading-[18px] text-[var(--ink-muted)]">
            {status}
            {settings.showDebugStats && `, ${settings.model}`}
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleTts}
          aria-label="Speak replies"
          aria-pressed={ttsEnabled}
          title={ttsEnabled ? 'Replies are spoken' : 'Replies are silent'}
          className={`${iconButton} ${ttsEnabled ? '!text-[var(--accent)]' : ''}`}
        >
          {ttsEnabled ? <Volume2 className="h-5 w-5" strokeWidth={1.6} /> : <VolumeX className="h-5 w-5" strokeWidth={1.6} />}
        </button>
        {settings.useAgentServer && (
          <button
            type="button"
            onClick={onToggleKillSwitch}
            title={killSwitchActive ? 'Let Mochi use this PC again' : 'Stop everything Mochi is doing (Ctrl+Shift+K)'}
            className={`mr-2 inline-flex h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 text-[15px] font-medium transition-colors pc:mr-0 ${
              killSwitchActive
                ? 'bg-[var(--ok)] text-[var(--bg-canvas)]'
                : busy
                  ? 'bg-[var(--stop)] text-white'
                  : 'border border-[var(--border-soft)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {killSwitchActive ? <Play className="h-3.5 w-3.5 fill-current" /> : <Square className="h-3 w-3 fill-current" />}
            {killSwitchActive ? 'Resume' : 'Stop'}
          </button>
        )}
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className={`mx-auto w-full max-w-[680px] px-5 py-4 ${isNewChat ? 'h-full' : ''}`}>
          {isNewChat && (
            <HomeStart
              mascotState={mood}
              dueTasks={dueTasks}
              pcAvailable={settings.useAgentServer}
              disabled={isStreaming || isGeneratingImage}
              onSend={(text) => onSendMessage(text)}
              onPrefill={(text) => {
                setInput(text);
                inputRef.current?.focus();
              }}
            />
          )}
          {!isNewChat && <div className="space-y-6">
        {messages.map((msg, index) => {
          // The start screen has already greeted the person.
          if (index === 0 && /^(msg-welcome|intro-)/.test(msg.id)) return null;
          const isLast = index === messages.length - 1;
          const isUser = msg.role === 'user';
          const showTokBadge =
            settings.showDebugStats &&
            !isUser &&
            ((isLast && isStreaming && liveTokensPerSec) ||
              (typeof msg.tokensPerSec === 'number' && msg.tokensPerSec > 0));
          const displayTok = isLast && isStreaming ? liveTokensPerSec : msg.tokensPerSec;

          return (
            <div key={msg.id} className="space-y-3">
              {isUser ? (
                <div className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br bg-[var(--bg-surface-soft)] px-4 py-3 text-[16px] leading-6">
                    {msg.images && msg.images.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {msg.images.map((src, i) => (
                          <img
                            key={i}
                            src={src}
                            alt="Attached"
                            className="h-24 w-24 rounded-xl object-cover border border-[var(--border-soft)]"
                          />
                        ))}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  </div>
                </div>
              ) : (
                <div className="text-[16px] leading-6" aria-live={isLast ? 'polite' : undefined}>
                  {isLast && isStreaming && !msg.content ? (
                    <p className="text-[var(--ink-muted)]">Thinking</p>
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  )}
                  {showTokBadge && displayTok && (
                    <p className="mt-1 text-[13px] tabular-nums text-[var(--ink-muted)]">{Math.round(displayTok)} tokens per second</p>
                  )}
                </div>
              )}

              {/* Rich Card */}
              {msg.cardType === 'japan-album' && <JapanAlbumCard />}
              {msg.cardType === 'kyoto-map' && <KyotoMapCard />}
              {msg.generatedImage && <GeneratedImageCard image={msg.generatedImage} />}
              {msg.cards && msg.cards.length > 0 && (
                <LiveCards
                  cards={msg.cards}
                  onSaveToTasks={onSaveToTasks}
                  onSaveToNotebook={onSaveToNotebook}
                  onApprovalDecision={onApprovalDecision}
                />
              )}

              {/* Live Next-Step Chips */}
              {msg.chips && msg.chips.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-0.5">
                  {msg.chips.map((chipText, cIdx) => (
                    <button
                      key={`${msg.id}-chip-${cIdx}`}
                      type="button"
                      disabled={isStreaming || isGeneratingImage}
                      onClick={() => onSendMessage(chipText)}
                      className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-[var(--border-soft)] px-3.5 py-2 text-left text-[15px] transition-colors hover:bg-[var(--bg-surface-soft)] disabled:opacity-60"
                    >
                      <span>{chipText}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Quick Action Chips */}
              {msg.quickActions && msg.quickActions.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-0.5">
                  {msg.quickActions
                    .filter((chip) => chip.action !== 'hardware-stats' || settings.showDebugStats)
                    .map((chip) => {
                      const dynamicLabel =
                        chip.action === 'hardware-stats'
                          ? `Hardware Stats: ${hardware.vramUsedGb} GB VRAM • ${hardware.tokensPerSec} tok/s`
                          : chip.label;

                      return (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => onQuickAction(chip)}
                          className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-[var(--border-soft)] px-3.5 py-2 text-left text-[15px] transition-colors hover:bg-[var(--bg-surface-soft)] disabled:opacity-60"
                        >
                          {renderChipIcon(chip.icon, chip.action)}
                          <span>{dynamicLabel}</span>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>
          );
        })}

        {isGeneratingImage && (
          <div role="status" className="flex aspect-square w-full max-w-[420px] flex-col items-center justify-center gap-4 rounded-2xl bg-[var(--bg-surface)] text-[15px] text-[var(--ink-muted)]">
            <MuseAvatar scale={3} state="thinking" />
            Making your image
          </div>
        )}
          </div>}
          <div ref={listEndRef} />
        </div>
      </main>

      {toast && (
        <div role="status" className="pointer-events-none absolute bottom-[84px] left-1/2 z-30 w-max max-w-[calc(100%-32px)] -translate-x-1/2 rounded-[10px] bg-[var(--ink-primary)] px-4 py-2.5 text-center text-[15px] leading-5 text-[var(--bg-canvas)]">
          {toast}
        </div>
      )}

      {/* Attached Image Preview */}
      {attachedImages.length > 0 && (
        <div className="mx-auto flex w-full max-w-[680px] items-center gap-2 px-5 pb-2">
          {attachedImages.map((img, idx) => (
            <div
              key={idx}
              className="relative h-12 w-12 overflow-hidden rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] shadow-sm"
            >
              <img src={img} alt="Attachment preview" className="h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
                aria-label="Remove attachment"
                className="absolute right-0 top-0 grid h-6 w-6 place-items-center rounded-bl-lg bg-black/75 text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {lastResponseMs !== null && settings.showDebugStats && !isStreaming && !isGeneratingImage && (
        <p className="pb-1 text-center text-[13px] tabular-nums text-[var(--ink-muted)]">
          Answered in {(lastResponseMs / 1000).toFixed(1)} s
        </p>
      )}

      <div className="mx-auto w-full max-w-[680px] shrink-0 px-4 pb-3 pc:pb-5">
        {imagineMode && (
          <div className="mb-2 flex h-10 w-fit items-center gap-2 rounded-[10px] bg-[var(--bg-surface-soft)] pl-3 text-[15px]">
            <Wand2 className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.6} />
            Make an image
            <button type="button" onClick={() => setImagineMode(false)} aria-label="Go back to chatting" className="grid h-10 w-10 place-items-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
              <X className="h-4 w-4" strokeWidth={1.8} />
            </button>
          </div>
        )}
        <form
          onSubmit={handleSubmit}
          className="flex h-14 items-center gap-1 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-1.5 focus-within:border-[var(--ink-muted)]"
        >
          <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
          <div ref={addRef} className="relative">
            <button type="button" onClick={() => setAddOpen((v) => !v)} aria-label="Add" aria-expanded={addOpen} className={iconButton}>
              <Plus className="h-5 w-5" strokeWidth={1.6} />
            </button>
            {addOpen && (
              <div className="absolute bottom-[52px] left-0 z-20 w-[200px] rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] p-1 shadow-[var(--shadow-pop)]">
                <button
                  type="button"
                  onClick={() => {
                    setAddOpen(false);
                    handleAttachClick();
                  }}
                  className="flex h-11 w-full items-center gap-3 rounded-lg px-3 text-[15px] hover:bg-[var(--bg-canvas)]"
                >
                  <ImageIcon className="h-[18px] w-[18px] text-[var(--ink-muted)]" strokeWidth={1.6} />
                  Add a photo
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddOpen(false);
                    setImagineMode(true);
                    inputRef.current?.focus();
                  }}
                  className="flex h-11 w-full items-center gap-3 rounded-lg px-3 text-[15px] hover:bg-[var(--bg-canvas)]"
                >
                  <Wand2 className="h-[18px] w-[18px] text-[var(--ink-muted)]" strokeWidth={1.6} />
                  Make an image
                </button>
              </div>
            )}
          </div>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={imagineMode ? 'Describe the image' : `Message ${BRAND.name}`}
            aria-label={imagineMode ? 'Describe the image' : `Message ${BRAND.name}`}
            className="h-11 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[var(--ink-muted)]"
          />
          {isStreaming || isGeneratingImage ? (
            <button type="button" onClick={onStopStreaming} aria-label="Stop this reply" className={sendButton}>
              <Square className="h-4 w-4 fill-current" />
            </button>
          ) : canSend ? (
            <button type="submit" aria-label="Send" className={sendButton}>
              <ArrowUp className="h-5 w-5" strokeWidth={2} />
            </button>
          ) : (
            <button
              type="button"
              disabled={liveBusy}
              onClick={() => void handleToggleLive()}
              aria-label={isLive ? 'Stop talking to Mochi' : 'Talk to Mochi'}
              aria-pressed={isLive}
              title={isLive ? 'Stop listening (Alt+Space)' : 'Talk to Mochi (Alt+Space)'}
              className={isLive ? sendButton : iconButton}
            >
              <AudioLines className="h-5 w-5" strokeWidth={1.8} />
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
