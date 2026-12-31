import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  Download,
  Loader2,
  Lock,
  Server,
  Share,
  Smartphone,
  Trash2,
  Zap,
} from 'lucide-react';
import { MuseAvatar } from './MuseAvatar';
import { DesktopSettingsSection } from './DesktopSettingsSection';
import { PhoneSection, isOnHomePc } from './PhoneSection';
import { UpdateSection } from './UpdateSection';
import { BRAND } from '../brand';
import { Fold, FoldGroup } from './Fold';
import { Page, PageTitle } from './ui';
import { changeServerModels, checkServerHealth, fetchServerModels, setServerModel, type ServerModels } from '../lib/agentClient';
import { fetchModels, testConnection } from '../lib/ollama';
import type { AppSettings, ConnectionStatus, FlavourTheme, OllamaModel } from '../types';

export interface SettingsViewProps {
  settings: AppSettings;
  connection: ConnectionStatus;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onConnection: (next: ConnectionStatus) => void;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PcSafetyStatus {
  os?: string;
  killSwitchActive?: boolean;
  trustedTools?: string[];
  turboMode?: boolean;
  promptTokenEstimate?: number;
}

const FLAVOURS: ReadonlyArray<{
  id: FlavourTheme;
  label: string;
}> = [
  { id: 'kinako', label: 'Kinako' },
  { id: 'pistachio', label: 'Pistachio' },
  { id: 'chocolate', label: 'Chocolate' },
  { id: 'creme-brulee', label: 'Crème Brûlée' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'strawberry', label: 'Strawberry' },
  { id: 'matcha', label: 'Matcha' },
  { id: 'taro', label: 'Taro' },
  { id: 'sesame', label: 'Sesame' },
];

const TRUSTABLE_PC_TOOLS = [
  { id: 'close_app', label: 'Close apps' },
  { id: 'type_text', label: 'Type text' },
  { id: 'press_keys', label: 'Press keys' },
  { id: 'click', label: 'Click the mouse' },
  { id: 'move_mouse', label: 'Move the mouse' },
] as const;

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[26px] w-[46px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        checked
          ? 'bg-[var(--accent)]'
          : 'bg-[color-mix(in_srgb,var(--ink-muted)_45%,transparent)]'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-[20px] w-[20px] rounded-full bg-[#fdf8ef] transition-transform duration-200 ${
          checked ? 'translate-x-[21px]' : 'translate-x-[1px]'
        }`}
      />
    </button>
  );
}

/** "14B, 8.6 GB" */
function modelMeta(model?: OllamaModel): string {
  const size = model?.sizeBytes ? `${(model.sizeBytes / 1024 ** 3).toFixed(1)} GB` : '';
  return [model?.parameterSize, size].filter(Boolean).join(', ');
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  connection,
  onUpdateSettings,
  onConnection,
}) => {
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingServer, setTestingServer] = useState(false);
  const [serverFeedback, setServerFeedback] = useState<{
    ok: boolean;
    message: string;
    calendarConfigured?: boolean;
    ntfyConfigured?: boolean;
  } | null>(null);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [modelFixed, setModelFixed] = useState(false);
  const [modelsComplete, setModelsComplete] = useState(false);
  const [manage, setManage] = useState<Pick<ServerModels, 'canManage' | 'download' | 'notice'>>({});
  const { download } = manage;
  const [newModel, setNewModel] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [modelsVersion, setModelsVersion] = useState(0);
  const [modelBusy, setModelBusy] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [installStatus, setInstallStatus] = useState<string | null>(null);
  const [gClientId, setGClientId] = useState('');
  const [gClientSecret, setGClientSecret] = useState('');
  const [calBusy, setCalBusy] = useState(false);
  const [calMsg, setCalMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pcStatus, setPcStatus] = useState<PcSafetyStatus | null>(null);
  const [trustedTools, setTrustedTools] = useState<string[]>([]);
  const [pcBusy, setPcBusy] = useState(false);
  const [pcFeedback, setPcFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!settings.useAgentServer) return;
    const base = (settings.agentServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    if (!base) return;
    const controller = new AbortController();
    const headers: Record<string, string> = {};
    if (settings.deviceToken.trim()) {
      headers.Authorization = `Bearer ${settings.deviceToken.trim()}`;
    }

    fetch(`${base}/pc/status`, { method: 'GET', mode: 'cors', headers, signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as PcSafetyStatus;
      })
      .then((data) => {
        setPcStatus(data);
        setTrustedTools(Array.isArray(data.trustedTools) ? data.trustedTools : []);
        setPcFeedback(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setPcStatus(null);
        setPcFeedback({
          ok: false,
          message: err instanceof Error ? `PC status offline (${err.message})` : 'PC status offline',
        });
      });

    return () => controller.abort();
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken]);

  const handleToggleTrustedTool = async (toolId: string, enabled: boolean) => {
    const nextTrusted = enabled
      ? Array.from(new Set([...trustedTools, toolId]))
      : trustedTools.filter((t) => t !== toolId);
    const prevTrusted = trustedTools;
    setTrustedTools(nextTrusted);
    setPcBusy(true);
    setPcFeedback(null);

    const base = (settings.agentServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.deviceToken.trim()) {
      headers.Authorization = `Bearer ${settings.deviceToken.trim()}`;
    }

    try {
      const res = await fetch(`${base}/pc/safety`, {
        method: 'POST',
        mode: 'cors',
        headers,
        body: JSON.stringify({ trustedTools: nextTrusted }),
      });
      const data = (await res.json().catch(() => null)) as (PcSafetyStatus & { error?: string }) | null;
      if (!res.ok) throw new Error(data?.error ?? `Save failed (${res.status})`);
      if (data && Array.isArray(data.trustedTools)) {
        setTrustedTools(data.trustedTools);
      }
      setPcFeedback({ ok: true, message: 'Safety policy updated' });
    } catch (err) {
      setTrustedTools(prevTrusted);
      setPcFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to update PC safety',
      });
    } finally {
      setPcBusy(false);
    }
  };

  const handleConnectCalendar = async () => {
    const base = (settings.agentServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.deviceToken.trim()) headers.Authorization = `Bearer ${settings.deviceToken.trim()}`;
    setCalBusy(true);
    setCalMsg(null);
    try {
      if (gClientId.trim() && gClientSecret.trim()) {
        const saveRes = await fetch(`${base}/auth/google/credentials`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ clientId: gClientId.trim(), clientSecret: gClientSecret.trim() }),
        });
        if (!saveRes.ok) throw new Error(`Save credentials failed (${saveRes.status})`);
      }
      const sessionRes = await fetch(`${base}/auth/google/start-session`, {
        method: 'POST',
        mode: 'cors',
        headers,
        body: JSON.stringify({}),
      });
      if (!sessionRes.ok) throw new Error(`Start OAuth session failed (${sessionRes.status})`);
      const sessionData = (await sessionRes.json().catch(() => ({}))) as { startUrl?: string };
      if (!sessionData.startUrl) throw new Error('Server did not return OAuth startUrl');
      const targetUrl = /^https?:\/\//i.test(sessionData.startUrl)
        ? sessionData.startUrl
        : `${base}${sessionData.startUrl.startsWith('/') ? '' : '/'}${sessionData.startUrl}`;
      window.open(targetUrl, '_blank', 'noopener');
      setCalMsg({ ok: true, text: 'Opened Google sign-in. Tap Test Agent Server once approved.' });
    } catch (err) {
      setCalMsg({ ok: false, text: err instanceof Error ? err.message : 'Unable to start Google sign-in' });
    } finally {
      setCalBusy(false);
    }
  };

  const handleDisconnectCalendar = async () => {
    const base = (settings.agentServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    const headers: Record<string, string> = {};
    if (settings.deviceToken.trim()) headers.Authorization = `Bearer ${settings.deviceToken.trim()}`;
    setCalBusy(true);
    setCalMsg(null);
    try {
      await fetch(`${base}/auth/google/disconnect`, { method: 'POST', headers });
      setServerFeedback((prev) => (prev ? { ...prev, calendarConfigured: false } : prev));
      setCalMsg({ ok: true, text: 'Google Calendar disconnected.' });
    } catch (err) {
      setCalMsg({ ok: false, text: err instanceof Error ? err.message : 'Disconnect failed' });
    } finally {
      setCalBusy(false);
    }
  };

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // What is really installed: asked of the server, or of Ollama itself when there is no server
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Ollama can still be starting, so keep looking until it answers.
    const look = async () => {
      let complete = false;
      try {
        if (settings.useAgentServer) {
          const r = await fetchServerModels(settings.agentServerUrl, settings.deviceToken);
          if (!active) return;
          setModelFixed(r.fixed);
          setModels(r.models);
          setManage(r);
          complete = r.ollamaUp !== false && !r.download;
        } else {
          const found = await fetchModels(settings.host);
          if (!active) return;
          setModels(found);
          complete = true;
        }
      } catch {
        // Tried again below.
      }
      if (!active) return;
      setModelsComplete(complete);
      if (!complete) timer = setTimeout(() => void look(), 3000);
    };
    void look();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, settings.host, modelsVersion]);

  const handleTestConnection = async () => {
    const trimmedHost = settings.host.trim();
    if (!trimmedHost || testing) return;

    setTesting(true);
    setTestFeedback(null);
    try {
      const result = await testConnection(trimmedHost);
      onConnection({ connected: result.ok, pingMs: result.ok ? result.pingMs : null, ollamaVersion: result.version });

      if (result.ok) {
        const fetched = await fetchModels(trimmedHost).catch(() => []);
        if (fetched.length > 0) {
          setModels(fetched);
        }
        setTestFeedback({
          ok: true,
          message:
            fetched.length > 0
              ? `Connected in ${result.pingMs}ms • ${fetched.length} models synced`
              : `Connected in ${result.pingMs}ms`,
        });
      } else {
        setTestFeedback({
          ok: false,
          message: result.error || 'Unable to reach Ollama host',
        });
      }
    } catch (err) {
      onConnection({ connected: false, pingMs: null });
      setTestFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestAgentServer = async () => {
    const trimmedUrl = settings.agentServerUrl.trim();
    if (!trimmedUrl || testingServer) return;

    setTestingServer(true);
    setServerFeedback(null);
    try {
      const res = await checkServerHealth(trimmedUrl, settings.deviceToken);
      if (res.ok) {
        const modelInfo = res.model ? ` • ${res.model}` : '';
        const ollamaInfo =
          res.ollamaOk === false ? ' (Ollama offline)' : res.ollamaOk ? ' • Ollama OK' : '';
        setServerFeedback({
          ok: true,
          message: `Connected${modelInfo}${ollamaInfo}`,
          calendarConfigured: res.calendarConfigured,
          ntfyConfigured: res.ntfyConfigured,
        });
      } else {
        setServerFeedback({
          ok: false,
          message: res.error || 'Unable to reach agent server',
        });
      }
    } catch (err) {
      setServerFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Server check failed',
      });
    } finally {
      setTestingServer(false);
    }
  };

  const handleSelectModel = async (name: string) => {
    if (name === settings.model || modelBusy) return;
    setModelBusy(true);
    setModelError(null);
    try {
      if (settings.useAgentServer) await setServerModel(settings.agentServerUrl, settings.deviceToken, name);
      onUpdateSettings({ model: name });
    } catch (err) {
      setModelError(err instanceof Error ? err.message : 'Could not switch the model');
    } finally {
      setModelBusy(false);
    }
  };

  const handleChangeModels = async (action: 'add' | 'remove' | 'cancel', name?: string) => {
    if (modelBusy) return;
    setModelBusy(true);
    setModelError(null);
    try {
      await changeServerModels(settings.agentServerUrl, settings.deviceToken, action, name);
      if (action === 'add') setNewModel('');
    } catch (err) {
      setModelError(err instanceof Error ? err.message : 'Could not change the models');
    } finally {
      setRemoving(null);
      setModelBusy(false);
      setModelsVersion((v) => v + 1); // reads the list again
    }
  };

  const handleInstallPwa = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setInstallStatus(`${BRAND.name} added to your home screen.`);
        setShowInstallGuide(false);
      }
      return;
    }
    setShowInstallGuide((prev) => !prev);
  };

  const inputWrapClass =
    'flex items-center rounded-xl border border-[var(--border-soft)] bg-[var(--bg-canvas)] px-3 py-2 focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)] transition-colors';
  const softBtnClass =
    'w-full flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-surface-soft)] border border-[var(--border-soft)] py-2.5 px-4 text-[15px] font-medium text-[var(--ink-primary)] hover:brightness-95  disabled:opacity-60 transition-colors';

  return (
    <Page>
      <PageTitle>Settings</PageTitle>

      <section className="mt-6">
        <h2 className="mb-2 flex justify-between px-1 text-[14px] font-medium leading-5 text-[var(--ink-muted)]">
          <span>Flavour</span>
          <span className="font-normal">{FLAVOURS.find((f) => f.id === settings.flavour)?.label}</span>
        </h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(60px,1fr))] gap-1">
          {FLAVOURS.map((item) => {
            const active = settings.flavour === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                aria-label={item.label}
                title={item.label}
                onClick={() => onUpdateSettings({ flavour: item.id })}
                className={`grid h-[60px] place-items-center rounded-xl border transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--bg-surface-soft)]'
                    : 'border-transparent hover:bg-[var(--bg-surface-soft)]'
                }`}
              >
                <MuseAvatar scale={1.5} flavour={item.id} animated={active} />
              </button>
            );
          })}
        </div>
      </section>

      <FoldGroup title="This PC">
        <Fold title="Connection" value={connection.connected ? 'Connected' : 'Offline'}>

            <label
              htmlFor="ollama-host-input"
              className="block text-[13px] text-[var(--ink-muted)] mb-1.5"
            >
              Ollama address
            </label>

            <div className={`${inputWrapClass} justify-between gap-2`}>
              <input
                id="ollama-host-input"
                type="url"
                value={settings.host}
                onChange={(e) => onUpdateSettings({ host: e.target.value })}
                placeholder="http://127.0.0.1:11434"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)]"
              />
              <span
                className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-medium ${
                  connection.connected
                    ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                    : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                }`}
              >
                {connection.connected
                  ? connection.pingMs !== null
                    ? `Connected, ${connection.pingMs} ms`
                    : 'Connected'
                  : 'Offline'}
              </span>
            </div>

            <p className="mt-1.5 mb-3 text-[13px] text-[var(--ink-muted)]">
              This PC, or another one on your Wi-Fi
            </p>

            <label
              htmlFor="image-gen-endpoint-input"
              className="block text-[13px] text-[var(--ink-muted)] mb-1.5"
            >
              Image generator address
            </label>

            <div className={inputWrapClass}>
              <input
                id="image-gen-endpoint-input"
                type="url"
                value={settings.imageGenEndpoint}
                onChange={(e) => onUpdateSettings({ imageGenEndpoint: e.target.value })}
                placeholder="http://127.0.0.1:7860"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)]"
              />
            </div>

            <p className="mt-1.5 mb-3 text-[13px] text-[var(--ink-muted)]">
              A1111, Forge or anything OpenAI-compatible
            </p>

            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className={softBtnClass}
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--ink-primary)]" />
              ) : (
                <Zap className="h-3.5 w-3.5 fill-current text-[var(--accent)]" />
              )}
              <span>{testing ? 'Testing' : 'Test connection'}</span>
            </button>

            {testFeedback && (
              <p
                className={`mt-2 text-center text-[13px] font-medium ${
                  testFeedback.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'
                }`}
              >
                {testFeedback.message}
              </p>
            )}
          </Fold>
<Fold title="Model" value={settings.model}>
            {models.length > 0 && !modelFixed && (
              <div role="radiogroup" aria-label="Model" className="overflow-hidden rounded-xl border border-[var(--border-soft)]">
                {models.map((model) => (
                  <div
                    key={model.name}
                    className={`flex items-center ${model.name === settings.model ? 'bg-[var(--bg-surface-soft)]' : 'hover:bg-[var(--bg-surface-soft)]'}`}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={model.name === settings.model}
                      disabled={modelBusy}
                      onClick={() => void handleSelectModel(model.name)}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3.5 py-2 text-left text-[15px] transition-colors disabled:opacity-60"
                    >
                      <span className="min-w-0 flex-1 truncate">{model.name}</span>
                      <span className="shrink-0 text-[13px] tabular-nums text-[var(--ink-muted)]">{modelMeta(model)}</span>
                      {!manage.canManage && (
                        <Check
                          className={`h-4 w-4 shrink-0 text-[var(--accent)] ${model.name === settings.model ? '' : 'invisible'}`}
                          strokeWidth={2}
                        />
                      )}
                    </button>
                    {manage.canManage && model.name === settings.model && (
                      <span className="grid h-11 w-11 shrink-0 place-items-center">
                        <Check className="h-4 w-4 text-[var(--accent)]" strokeWidth={2} />
                      </span>
                    )}
                    {manage.canManage && model.name !== settings.model && (removing === model.name ? (
                      <span className="flex shrink-0 items-center pr-1.5 text-[13px] font-medium">
                        <button type="button" disabled={modelBusy} onClick={() => void handleChangeModels('remove', model.name)} className="min-h-11 px-2 text-[var(--danger)] disabled:opacity-60">
                          Remove
                        </button>
                        <button type="button" onClick={() => setRemoving(null)} className="min-h-11 px-2 text-[var(--ink-muted)]">
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Remove ${model.name}`}
                        title="Remove from this PC"
                        disabled={modelBusy}
                        onClick={() => setRemoving(model.name)}
                        className="grid h-11 w-11 shrink-0 place-items-center text-[var(--ink-muted)] hover:text-[var(--danger)] disabled:opacity-60"
                      >
                        <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <p className="mt-2 text-[13px] leading-5 text-[var(--ink-muted)]">
              {modelFixed
                ? 'This model is set in server/.env.'
                : download
                  ? `Downloading ${download.name}, ${download.percent}% done. ${download.automatic ? 'Mochi tests it and switches to it by itself.' : 'You can go on using Mochi.'}`
                : !modelsComplete
                  ? `Waiting for Ollama, so your other models can be listed. If this doesn't change, open the Ollama app on your PC.`
                  : models.length > 0
                    ? 'Every model installed in Ollama. The one you pick is used on all your devices.'
                    : 'Ollama is running, but no models are installed yet.'}
            </p>
            {manage.canManage && (download && !download.automatic ? (
              <button type="button" disabled={modelBusy} onClick={() => void handleChangeModels('cancel')} className="min-h-11 text-[15px] font-medium text-[var(--accent)] disabled:opacity-60">
                Cancel download
              </button>
            ) : !download && (
              <form
                className="mt-3 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newModel.trim()) void handleChangeModels('add', newModel);
                }}
              >
                <input
                  id="new-model-input"
                  aria-label="Model to add"
                  value={newModel}
                  onChange={(e) => setNewModel(e.target.value)}
                  placeholder="Add a model, like qwen3.5:9b"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--border-soft)] bg-transparent px-3.5 text-[16px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)] placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)]"
                />
                <button type="submit" disabled={modelBusy || !newModel.trim()} className="min-h-11 shrink-0 rounded-xl px-3 text-[15px] font-medium text-[var(--accent)] disabled:opacity-50">
                  Add
                </button>
              </form>
            ))}
            {manage.canManage && !download && (
              <p className="mt-1.5 text-[13px] leading-5 text-[var(--ink-muted)]">
                Find names on{' '}
                <a href="https://ollama.com/search?c=tools" target="_blank" rel="noreferrer" className="underline">
                  ollama.com
                </a>
                . Pick one that is smaller than your graphics memory.
              </p>
            )}
            {manage.notice && !download && !modelError && (
              <p role="status" className={`mt-1 text-[13px] ${manage.notice.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}`}>{manage.notice.message}</p>
            )}
            {modelError && <p className="mt-1 text-[13px] text-[var(--danger)]">{modelError}</p>}

            <div className="mt-3.5 flex items-center justify-between gap-3">
              <span className="text-[15px] text-[var(--ink-primary)]">
                Let Mochi look at photos
              </span>
              <ToggleSwitch
                checked={settings.visionEnabled}
                onChange={(visionEnabled) => onUpdateSettings({ visionEnabled })}
                label="Let Mochi look at photos"
              />
            </div>
          </Fold>
<Fold title="Tasks and PC control" value={settings.useAgentServer ? 'On' : 'Off'}>

            <div className="flex items-center justify-between gap-3 mb-3">
              <span className="text-[15px] text-[var(--ink-primary)]">
                Let Mochi use tasks and this PC
              </span>
              <ToggleSwitch
                checked={settings.useAgentServer}
                onChange={(useAgentServer) => onUpdateSettings({ useAgentServer })}
                label="Let Mochi use tasks and this PC"
              />
            </div>

            <label
              htmlFor="agent-server-url-input"
              className="block text-[13px] text-[var(--ink-muted)] mb-1.5"
            >
              Server address
            </label>
            <div className={`${inputWrapClass} mb-3`}>
              <input
                id="agent-server-url-input"
                type="url"
                value={settings.agentServerUrl}
                onChange={(e) => onUpdateSettings({ agentServerUrl: e.target.value })}
                placeholder="http://127.0.0.1:8787"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)]"
              />
            </div>

            <label
              htmlFor="agent-device-token-input"
              className="block text-[13px] text-[var(--ink-muted)] mb-1.5"
            >
              Device token
            </label>
            <div className={`${inputWrapClass} mb-3`}>
              <input
                id="agent-device-token-input"
                type="password"
                value={settings.deviceToken}
                onChange={(e) => onUpdateSettings({ deviceToken: e.target.value })}
                placeholder="Enter device bearer token"
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)]"
              />
            </div>

            <button
              type="button"
              onClick={handleTestAgentServer}
              disabled={testingServer}
              className={softBtnClass}
            >
              {testingServer ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--ink-primary)]" />
              ) : (
                <Server className="h-3.5 w-3.5 text-[var(--ink-primary)]" />
              )}
              <span>{testingServer ? 'Testing' : 'Test connection'}</span>
            </button>

            {serverFeedback && (
              <div className="mt-2 space-y-2">
                <p
                  className={`text-center text-[13px] font-medium ${
                    serverFeedback.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'
                  }`}
                >
                  {serverFeedback.message}
                </p>
                {serverFeedback.ok &&
                  (typeof serverFeedback.calendarConfigured === 'boolean' ||
                    typeof serverFeedback.ntfyConfigured === 'boolean') && (
                    <dl className="space-y-1.5 text-[13px]">
                      {typeof serverFeedback.calendarConfigured === 'boolean' && (
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-[var(--ink-muted)]">Calendar</dt>
                          <dd
                            className={`font-medium ${
                              serverFeedback.calendarConfigured
                                ? 'text-[var(--ok)]'
                                : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {serverFeedback.calendarConfigured ? 'OAuth ready' : 'Not configured'}
                          </dd>
                        </div>
                      )}
                      {typeof serverFeedback.ntfyConfigured === 'boolean' && (
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-[var(--ink-muted)]">ntfy Push</dt>
                          <dd
                            className={`font-medium ${
                              serverFeedback.ntfyConfigured
                                ? 'text-[var(--ok)]'
                                : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {serverFeedback.ntfyConfigured ? 'Active' : 'Not configured'}
                          </dd>
                        </div>
                      )}
                    </dl>
                  )}
              </div>
            )}
          </Fold>
{settings.useAgentServer && (
          <Fold title="Safety" value={pcStatus?.killSwitchActive ? 'Stopped' : pcStatus?.turboMode ? 'Turbo mode on' : pcStatus ? 'Asks first' : 'Offline'}>
              

              <dl className="mb-3 space-y-1.5 text-[13px]">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--ink-muted)]">Windows</dt>
                  <dd className="text-right font-medium text-[var(--ink-primary)]">
                    {pcStatus?.os ?? '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--ink-muted)]">Prompt size</dt>
                  <dd className="text-right font-medium text-[var(--ink-primary)]">
                    {typeof pcStatus?.promptTokenEstimate === 'number'
                      ? `~${pcStatus.promptTokenEstimate} tok`
                      : '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--ink-muted)]">Emergency stop</dt>
                  <dd
                    className={`text-right font-medium ${
                      pcStatus?.killSwitchActive ? 'text-[var(--danger)]' : 'text-[var(--ok)]'
                    }`}
                  >
                    {pcStatus
                      ? pcStatus.killSwitchActive
                        ? 'On, nothing runs'
                        : 'Ready'
                      : 'Unknown'}
                  </dd>
                </div>
              </dl>

              <div className="mb-3 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[16px] font-medium text-[var(--ink-primary)]">
                    <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Turbo mode</span>
                  </div>
                  <p className="text-[13px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                    Run PC actions without asking every time. Password managers &amp; banking stay blocked.
                  </p>
                </div>
                <ToggleSwitch
                  checked={Boolean(pcStatus?.turboMode)}
                  onChange={async (next) => {
                    const base = (settings.agentServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
                    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                    if (settings.deviceToken.trim()) headers.Authorization = `Bearer ${settings.deviceToken.trim()}`;
                    setPcStatus((prev) => ({ ...(prev ?? {}), turboMode: next }));
                    try {
                      const res = await fetch(`${base}/pc/safety`, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify({ turboMode: next }),
                      });
                      const data = (await res.json().catch(() => null)) as { error?: string } | null;
                      if (!res.ok) throw new Error(data?.error ?? `Save failed (${res.status})`);
                    } catch (err) {
                      setPcStatus((prev) => ({ ...(prev ?? {}), turboMode: !next }));
                      setPcFeedback({ ok: false, message: err instanceof Error ? err.message : 'Unable to update PC safety' });
                    }
                  }}
                  label="Turbo mode"
                />
              </div>

              <p className="text-[13px] text-[var(--ink-muted)] mb-2.5">
                Mochi won't ask first for anything you turn on here.
              </p>

              <div className={`space-y-2.5 ${pcBusy ? 'opacity-70' : ''}`}>
                {TRUSTABLE_PC_TOOLS.map((tool) => {
                  const checked = trustedTools.includes(tool.id);
                  return (
                    <div
                      key={tool.id}
                      className="flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <span className="text-[14px] text-[var(--ink-primary)]">{tool.label}</span>
                      </div>
                      <ToggleSwitch
                        checked={checked}
                        onChange={(next) => handleToggleTrustedTool(tool.id, next)}
                        label={`Trusted Mode for ${tool.id}`}
                      />
                    </div>
                  );
                })}
              </div>

              {pcFeedback && (
                <p
                  className={`mt-2.5 text-center text-[13px] font-medium ${
                    pcFeedback.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'
                  }`}
                >
                  {pcFeedback.message}
                </p>
              )}

              <div className="mt-3 flex items-start gap-1.5 rounded-xl bg-[var(--bg-surface-soft)] border border-[var(--border-soft)] px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">
                <Lock className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--ink-primary)]" />
                <span>
                  Password managers &amp; banking apps are permanently blocked even with approval.
                </span>
              </div>
            </Fold>
)}
        {isOnHomePc() && (
          <Fold title="Phone access">
            <PhoneSection agentServerUrl={settings.agentServerUrl} deviceToken={settings.deviceToken} />
          </Fold>
        )}

      </FoldGroup>

      <FoldGroup title="How Mochi helps">
        <DesktopSettingsSection agentServerUrl={settings.agentServerUrl} deviceToken={settings.deviceToken} />
        <Fold title="Chats and history" value={settings.localHistory ? 'Saved on this device' : 'Not saved'}>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[15px] text-[var(--ink-primary)]">
                  Show model and speed
                </span>
                <ToggleSwitch
                  checked={settings.showDebugStats}
                  onChange={(showDebugStats) => onUpdateSettings({ showDebugStats })}
                  label="Show model and speed"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[15px] text-[var(--ink-primary)]">
                  Keep chat history
                </span>
                <ToggleSwitch
                  checked={settings.localHistory}
                  onChange={(localHistory) => onUpdateSettings({ localHistory })}
                  label="Keep chat history"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[15px] text-[var(--ink-primary)]">
                  Show replies as they are written
                </span>
                <ToggleSwitch
                  checked={settings.streamResponses}
                  onChange={(streamResponses) =>
                    onUpdateSettings({ streamResponses })
                  }
                  label="Show replies as they are written"
                />
              </div>
            </div>

</Fold>

      </FoldGroup>

      <FoldGroup title="Accounts and updates">
        <Fold title="Google Calendar" value={serverFeedback?.calendarConfigured ? 'Connected' : undefined}>
            

            <p className="text-[13px] text-[var(--ink-muted)] mb-3 leading-relaxed">
              Create an OAuth Client ID in Google Cloud Console with redirect URI{' '}
              <code className="text-[var(--ink-primary)]">
                http://127.0.0.1:8787/auth/google/callback
              </code>
              , or drop <code className="text-[var(--ink-primary)]">credentials.json</code> into{' '}
              <code className="text-[var(--ink-primary)]">server/</code>.
            </p>

            <div className="space-y-2 mb-3">
              <input
                type="text"
                value={gClientId}
                onChange={(e) => setGClientId(e.target.value)}
                placeholder="Google Client ID (optional if credentials.json exists)"
                spellCheck={false}
                className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)] focus:border-[var(--accent)]"
              />
              <input
                type="password"
                value={gClientSecret}
                onChange={(e) => setGClientSecret(e.target.value)}
                placeholder="Google Client Secret"
                autoComplete="off"
                className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] outline-none placeholder:text-[color-mix(in_srgb,var(--ink-muted)_60%,transparent)] focus:border-[var(--accent)]"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleConnectCalendar}
                disabled={calBusy}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-surface-soft)] border border-[var(--border-soft)] py-2.5 px-4 text-[15px] font-medium text-[var(--ink-primary)] hover:brightness-95  disabled:opacity-60 transition-colors"
              >
                <Calendar className="h-3.5 w-3.5 text-[var(--ink-primary)]" />
                <span>{calBusy ? 'Connecting...' : 'Connect Google Calendar'}</span>
              </button>
              {serverFeedback?.calendarConfigured && (
                <button
                  type="button"
                  onClick={handleDisconnectCalendar}
                  disabled={calBusy}
                  className="rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-3 py-2.5 text-[14px] font-medium text-[var(--ink-muted)] hover:text-[var(--danger)] transition-colors"
                >
                  Disconnect
                </button>
              )}
            </div>

            {calMsg && (
              <p
                className={`mt-2 text-center text-[13px] font-medium ${
                  calMsg.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'
                }`}
              >
                {calMsg.text}
              </p>
            )}
          </Fold>
{isOnHomePc() && (
          <Fold title="Updates">
            <UpdateSection agentServerUrl={settings.agentServerUrl} deviceToken={settings.deviceToken} />
          </Fold>
        )}
        <Fold title="Install as an app">            <button
              type="button"
              onClick={handleInstallPwa}
              className={`mt-3.5 ${softBtnClass}`}
            >
              <Download className="h-4 w-4 text-[var(--ink-primary)] stroke-[1.9]" />
              <span>Install</span>
            </button>

            {installStatus && (
              <p className="mt-2 text-center text-[13px] font-medium text-[var(--ok)]">
                {installStatus}
              </p>
            )}

            {showInstallGuide && (
              <div className="mt-2.5 rounded-xl bg-[var(--bg-surface-soft)] border border-[var(--border-soft)] p-3 text-[13px] text-[var(--ink-muted)] space-y-2">
                <div className="flex items-start gap-2">
                  <Share className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--ink-primary)]" />
                  <p>
                    <span className="font-medium text-[var(--ink-primary)]">iOS Safari:</span>{' '}
                    Tap <span className="font-medium">Share</span> →{' '}
                    <span className="font-medium">Add to Home Screen</span>.
                  </p>
                </div>
                <div className="flex items-start gap-2">
                  <Smartphone className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--ink-primary)]" />
                  <p>
                    <span className="font-medium text-[var(--ink-primary)]">
                      Android Chrome:
                    </span>{' '}
                    Open browser menu (<span className="font-medium">⋮</span>) →{' '}
                    <span className="font-medium">Install app</span>.
                  </p>
                </div>
              </div>
            )}
          </Fold>

      </FoldGroup>

      {connection.ollamaVersion && (
        <p className="mt-6 px-1 text-[14px] text-[var(--ink-muted)]">Ollama {connection.ollamaVersion}</p>
      )}
    </Page>
  );
};

export default SettingsView;
