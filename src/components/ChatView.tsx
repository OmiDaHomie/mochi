import React, { useEffect, useRef, useState } from 'react';
import {
  Settings,
  Plus,
  Radio,
  ArrowUp,
  Square,
  X,
  Image as ImageIcon,
  Calendar,
  FolderOpen,
  Cpu,
  Sparkles,
  ShieldAlert,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AppSettings, ChatMessage, HardwareStats, QuickAction } from '../types';
import { BRAND } from '../brand';
import { MuseAvatar, type MascotState } from './MuseAvatar';
import { GeneratedImageCard, JapanAlbumCard, KyotoMapCard } from './RichCards';
import { LiveCards, type NotebookEntry } from './LiveCards';

interface ChatViewProps {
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
  onOpenSettings: () => void;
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

export const ChatView: React.FC<ChatViewProps> = ({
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
  onOpenSettings,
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
  const [isLive, setIsLive] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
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
                setIsLive(ev.active);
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
          setIsLive(cfg.active);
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
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken]);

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
      showToast('Tip: Enable Vision Models in Settings for multimodal image input.');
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
      setIsLive(activeNow);
      showToast(
        activeNow ? 'Mochi Live active — use the top bar or Alt+Space' : 'Mochi Live paused',
        3600
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      showToast(`Could not toggle Mochi Live (${msg}).`, 4200);
    } finally {
      setLiveBusy(false);
    }
  };

  const canSend = input.trim().length > 0 || attachedImages.length > 0;
  const effectiveMascotState: MascotState = isLive ? 'listening' : mascotState;
  const isKinako = !settings.flavour || settings.flavour === 'kinako';

  return (
    <div className="relative flex flex-1 flex-col min-h-0 bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {/* Lamp-lit Companion Header */}
      <div className="sticky top-0 z-20 px-3 pt-3 pb-1.5 bg-[var(--bg-canvas)]/92 backdrop-blur-md">
        <header
          className="relative overflow-hidden rounded-[28px] border border-[var(--border-soft)] px-4 pt-3.5 pb-4 text-center shadow-[var(--shadow-clay-sm)]"
          style={{
            background: isKinako
              ? 'radial-gradient(120% 130% at 50% -20%, #241b14 0%, #1a1512 60%)'
              : 'var(--bg-surface)',
          }}
        >
          {/* Warm terracotta lamp glow behind mascot */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 -top-8 h-[170px] w-[170px] -translate-x-1/2 rounded-full"
            style={{
              background: isKinako
                ? 'radial-gradient(closest-side, rgba(217,131,92,0.20), transparent)'
                : 'radial-gradient(closest-side, color-mix(in srgb, var(--accent) 16%, transparent), transparent)',
            }}
          />

          {/* Top Controls Row */}
          <div className="relative z-10 flex items-center justify-between gap-2">
            {/* Left Menu + Mute icon buttons */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenSidebar}
                aria-label="Open chat threads"
                className="flex h-[38px] w-[38px] items-center justify-center rounded-[12px] border border-[var(--border-soft)] bg-[var(--bg-surface-soft)]/70 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] active:scale-95"
              >
                <span className="flex flex-col gap-[4.5px]" aria-hidden="true">
                  <span className="block h-[1.8px] w-4 rounded-full bg-current" />
                  <span className="block h-[1.8px] w-4 rounded-full bg-current" />
                </span>
              </button>

              <button
                type="button"
                onClick={onToggleTts}
                aria-label={ttsEnabled ? 'Mute local voice replies' : 'Unmute local voice replies'}
                aria-pressed={ttsEnabled}
                title={ttsEnabled ? 'Local TTS on' : 'Local TTS muted'}
                className={`flex h-[38px] w-[38px] items-center justify-center rounded-[12px] border transition active:scale-95 ${
                  ttsEnabled
                    ? 'bg-[var(--ok-soft)] border-[var(--ok)]/40 text-[var(--ok)]'
                    : 'bg-[var(--bg-surface-soft)]/70 border-[var(--border-soft)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {ttsEnabled ? (
                  <Volume2 className="h-[16px] w-[16px]" strokeWidth={2} />
                ) : (
                  <VolumeX className="h-[16px] w-[16px]" strokeWidth={1.9} />
                )}
              </button>
            </div>

            {/* Right calm Kill pill + Settings icon button */}
            <div className="flex items-center gap-1.5">
              {settings.useAgentServer && (
                <button
                  type="button"
                  onClick={onToggleKillSwitch}
                  aria-label={killSwitchActive ? 'Resume agent actions' : 'Kill switch stop'}
                  title={killSwitchActive ? 'Resume PC agent' : 'Emergency stop'}
                  className={`inline-flex h-[36px] items-center gap-1.5 rounded-full px-3 text-[12px] font-bold tracking-[0.05em] border transition active:scale-95 ${
                    killSwitchActive
                      ? 'bg-[var(--ok-soft)] border-[var(--ok)]/40 text-[var(--ok)]'
                      : 'bg-[var(--danger-soft)] border-[var(--danger)]/40 text-[var(--danger)]'
                  }`}
                >
                  {killSwitchActive ? (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="h-3.5 w-3.5" strokeWidth={2.2} />
                      <span>Stop</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="Open Local Settings"
                className="flex h-[38px] w-[38px] items-center justify-center rounded-[12px] border border-[var(--border-soft)] bg-[var(--bg-surface-soft)]/70 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] active:scale-95"
              >
                <Settings className="h-[17px] w-[17px]" strokeWidth={1.85} />
              </button>
            </div>
          </div>

          {/* Centered Companion Presence */}
          <div className="relative z-10 -mt-2 flex flex-col items-center">
            <MuseAvatar size={76} state={effectiveMascotState} />
            <h1 className="mt-2 font-display text-[28px] font-semibold tracking-[0.01em] text-[var(--ink-primary)] leading-none">
              {BRAND.name}
            </h1>
            <p className="mt-1 font-display italic text-[14px] text-[var(--ink-muted)]">
              {BRAND.tagline}
            </p>
            {settings.showDebugStats && (
              <span className="mt-1.5 inline-flex max-w-[190px] truncate items-center rounded-full bg-[var(--bg-surface-soft)] border border-[var(--border-soft)] px-2.5 py-[2px] text-[10px] font-medium text-[var(--ink-muted)]">
                {BRAND.modelBadge} • {settings.model}
              </span>
            )}
          </div>
        </header>
      </div>

      {/* Scrollable Message List */}
      <main className="flex-1 overflow-y-auto px-4 pt-2 pb-4 space-y-4">
        {messages.map((msg, index) => {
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
              {/* Message: Mochi in cream letter-paper bubble + avatar, User in roasted-caramel bubble */}
              {isUser ? (
                <div className="flex justify-end">
                  <div className="max-w-[84%] rounded-[22px] rounded-br-[7px] bg-[var(--accent-soft)] px-4 py-3 text-[14.5px] leading-[1.48] text-[var(--ink-primary)] shadow-[0_3px_10px_rgba(0,0,0,0.22)]">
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
                <div className="flex items-end gap-2.5 max-w-[92%]">
                  <MuseAvatar
                    size={34}
                    state={isLast && isStreaming ? 'thinking' : 'idle'}
                    className="mb-0.5"
                  />
                  <div className="min-w-0 rounded-[22px] rounded-bl-[7px] bg-[var(--mochi-paper,#f1e7d4)] px-4 py-3 text-[15px] leading-[1.52] text-[var(--mochi-ink,#3c2f21)] shadow-[0_3px_14px_rgba(0,0,0,0.28)]">
                    {isLast && isStreaming && !msg.content ? (
                      <div
                        className="flex items-center gap-2 py-0.5 text-[var(--mochi-ink,#3c2f21)]/75"
                        aria-live="polite"
                      >
                        <span className="text-[13.5px] font-medium">
                          {BRAND.name} is thinking…
                        </span>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                    )}

                    {showTokBadge && displayTok && (
                      <div className="mt-1.5 flex justify-end">
                        <span className="inline-flex rounded-full bg-black/10 px-2 py-0.5 text-[10px] font-medium text-[var(--mochi-ink,#3c2f21)]/75">
                          {Math.round(displayTok)} tok/s
                        </span>
                      </div>
                    )}
                  </div>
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
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] border border-[var(--border-soft)] shadow-[var(--shadow-clay-sm)] transition hover:bg-[var(--bg-surface-soft)] active:scale-[0.98] disabled:opacity-50"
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
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] border border-[var(--border-soft)] shadow-[var(--shadow-clay-sm)] transition hover:bg-[var(--bg-surface-soft)] active:scale-[0.98]"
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
          <div className="mochi-clay w-full overflow-hidden rounded-[22px]">
            <div className="flex aspect-square w-full animate-pulse flex-col items-center justify-center gap-3 bg-[var(--bg-surface-soft)]">
              <MuseAvatar size={44} state="thinking" />
              <span className="text-[13px] font-medium text-[var(--ink-muted)]">
                Generating image…
              </span>
            </div>
          </div>
        )}

        <div ref={listEndRef} />
      </main>

      {/* Gentle Toast */}
      {toast && (
        <div className="pointer-events-none absolute bottom-[76px] left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--ink-primary)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--bg-surface)] shadow-lg">
          {toast}
        </div>
      )}

      {/* Attached Image Preview */}
      {attachedImages.length > 0 && (
        <div className="flex items-center gap-2 px-5 pb-1.5">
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
                className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
            <ImageIcon className="h-3 w-3" />
            Ready to send
          </span>
        </div>
      )}

      {/* Subtle Last Response Time Pill (shown when debug stats on or after a fast reply) */}
      {lastResponseMs !== null && settings.showDebugStats && !isStreaming && !isGeneratingImage && (
        <div className="flex justify-center px-4 pb-1">
          <span className="inline-flex items-center rounded-full bg-[var(--bg-surface-soft)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
            Response •{' '}
            {lastResponseMs < 1000
              ? `${Math.round(lastResponseMs)}ms`
              : `${(lastResponseMs / 1000).toFixed(1)}s`}
          </span>
        </div>
      )}

      {/* Floating Claymorphic Capsule Input Bar */}
      <div className="px-4 pt-1 pb-1">
        <form
          onSubmit={handleSubmit}
          className="mochi-clay flex items-center gap-2 rounded-full px-3 py-2"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={handleAttachClick}
            aria-label="Attach image"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] transition hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)] active:scale-95"
          >
            <Plus className="h-[20px] w-[20px]" strokeWidth={1.9} />
          </button>

          <button
            type="button"
            onClick={() => setImagineMode((prev) => !prev)}
            aria-label={imagineMode ? 'Disable Imagine mode' : 'Enable Imagine mode'}
            aria-pressed={imagineMode}
            title={imagineMode ? 'Imagine mode active' : 'Generate image'}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
              imagineMode
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/30'
                : 'text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Sparkles className="h-[17px] w-[17px]" strokeWidth={1.95} />
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={imagineMode ? 'Describe an image to generate...' : `Tell ${BRAND.name} anything...`}
            aria-label={imagineMode ? 'Describe an image to generate' : `Tell ${BRAND.name} anything`}
            className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
          />

          {isStreaming || isGeneratingImage ? (
            <button
              type="button"
              onClick={onStopStreaming}
              aria-label="Stop generating"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:opacity-95 active:scale-95"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : canSend ? (
            <button
              type="submit"
              aria-label="Send message"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:opacity-95 active:scale-95"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.3} />
            </button>
          ) : (
            <button
              type="button"
              disabled={liveBusy}
              onClick={() => void handleToggleLive()}
              aria-label={isLive ? 'Stop Mochi Live' : 'Go Live'}
              aria-pressed={isLive}
              title={isLive ? 'Stop Mochi Live (Alt+Space)' : 'Activate Mochi Live (Alt+Space)'}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition active:scale-95 disabled:opacity-60 ${
                isLive
                  ? 'bg-[#d9835c] text-[#241409] shadow-[0_2px_12px_rgba(217,131,92,0.45)]'
                  : 'bg-[var(--bg-surface-soft)] text-[var(--ink-primary)] border border-[var(--border-soft)] hover:border-[#d9835c]/50'
              }`}
            >
              {isLive ? (
                <>
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#241409]/70" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[#241409]" />
                  </span>
                  <span>Live</span>
                </>
              ) : (
                <>
                  <Radio className="h-3.5 w-3.5 text-[#d9835c]" strokeWidth={2.2} />
                  <span>Go Live</span>
                </>
              )}
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
