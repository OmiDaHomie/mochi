import React, { useEffect, useMemo, useState } from 'react';
import { Monitor, Play, Sparkles, Trash2 } from 'lucide-react';
import type { DesktopWindowPrefs, DisplayInfo } from '../types';
import {
  apiDeleteRoutine,
  apiListRoutines,
  apiRunRoutine,
  type SavedRoutineItem,
} from '../lib/workspaceClient';

interface DesktopSettingsSectionProps {
  agentServerUrl: string;
  deviceToken: string;
}

const MODES = ['observe', 'guide', 'assist', 'act'] as const;
const PROACTIVITY = [
  { id: 'off', label: 'Off' },
  { id: 'on_ask', label: 'On ask' },
  { id: 'suggestions', label: 'Suggest' },
  { id: 'active', label: 'Active' },
] as const;

export const DesktopSettingsSection: React.FC<DesktopSettingsSectionProps> = ({
  agentServerUrl,
  deviceToken,
}) => {
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [prefs, setPrefs] = useState<DesktopWindowPrefs>({
    mainDisplayIndex: 0,
    liveDisplayIndex: -1,
    alwaysOnTop: false,
    startMinimized: false,
    rememberBounds: true,
  });
  const [controlMode, setControlMode] = useState<string>('assist');
  const [proactivity, setProactivity] = useState<string>('on_ask');
  const [routines, setRoutines] = useState<SavedRoutineItem[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const isDesktop = Boolean(typeof window !== 'undefined' && window.mochiDesktop?.isDesktop);
  const headers = useMemo<HeadersInit>(
    () => ({
      'Content-Type': 'application/json',
      ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
    }),
    [deviceToken],
  );
  const base = agentServerUrl.replace(/\/+$/, '');

  useEffect(() => {
    if (isDesktop && window.mochiDesktop) {
      void window.mochiDesktop.getDisplays().then(setDisplays).catch(() => {});
      void window.mochiDesktop.getWindowPrefs().then(setPrefs).catch(() => {});
    }
    void fetch(`${base}/pc/live/state`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.config?.controlMode) setControlMode(data.config.controlMode);
        if (data?.proactivityLevel) setProactivity(data.proactivityLevel);
      })
      .catch(() => {});
    void apiListRoutines(base, deviceToken).then(setRoutines).catch(() => {});
  }, [base, deviceToken, headers, isDesktop]);

  const updatePrefs = async (patch: Partial<DesktopWindowPrefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
    if (window.mochiDesktop) {
      const updated = await window.mochiDesktop.setWindowPrefs(patch).catch(() => null);
      if (updated) setPrefs(updated);
    }
  };

  const setMode = async (mode: string) => {
    setControlMode(mode);
    await fetch(`${base}/pc/live/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ controlMode: mode }),
    }).catch(() => {});
  };

  const setProactivityLevel = async (level: string) => {
    setProactivity(level);
    await fetch(`${base}/pc/live/proactivity`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ level }),
    }).catch(() => {});
  };

  const handleRunRoutine = async (name: string) => {
    const res = await apiRunRoutine(base, deviceToken, name);
    setStatusMsg(res.message || (res.ok ? `Ran "${name}".` : 'Failed to run routine.'));
    setTimeout(() => setStatusMsg(null), 3500);
  };

  const handleDeleteRoutine = async (name: string) => {
    await apiDeleteRoutine(base, deviceToken, name);
    setRoutines((prev) => prev.filter((r) => r.name !== name));
  };

  return (
    <div className="space-y-4">
      {/* Window & Monitor Placement */}
      <section className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-4 space-y-3 shadow-[var(--shadow-clay)]">
        <div className="flex items-center gap-2">
          <Monitor className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-[14px] font-bold">Window & Monitor Placement</h3>
        </div>
        {!isDesktop ? (
          <p className="text-[12px] text-[var(--ink-muted)]">
            Open Mochi in the desktop app to choose which monitor Mochi and the Live Bar launch on.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[var(--ink-muted)]">
                Open Mochi main window on
              </label>
              <select
                value={prefs.mainDisplayIndex}
                onChange={(e) => void updatePrefs({ mainDisplayIndex: Number(e.target.value) })}
                className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] outline-none focus:border-[var(--accent)]"
              >
                {displays.map((d) => (
                  <option key={d.id} value={d.index}>
                    Monitor {d.index + 1} ({d.bounds.width}×{d.bounds.height}){d.isPrimary ? ' · Primary' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[var(--ink-muted)]">
                Open Live Bar on
              </label>
              <select
                value={prefs.liveDisplayIndex}
                onChange={(e) => void updatePrefs({ liveDisplayIndex: Number(e.target.value) })}
                className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] outline-none focus:border-[var(--accent)]"
              >
                <option value={-1}>Same as main window</option>
                {displays.map((d) => (
                  <option key={d.id} value={d.index}>
                    Monitor {d.index + 1} ({d.bounds.width}×{d.bounds.height}){d.isPrimary ? ' · Primary' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 gap-2 pt-1 text-[12.5px]">
              {[
                { key: 'alwaysOnTop', label: 'Keep Mochi always on top' },
                { key: 'startMinimized', label: 'Start minimized to tray' },
                { key: 'rememberBounds', label: 'Remember window size & position' },
              ].map((item) => (
                <label key={item.key} className="flex items-center justify-between gap-2 cursor-pointer">
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[item.key as keyof DesktopWindowPrefs])}
                    onChange={(e) => void updatePrefs({ [item.key]: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Live Assist Mode & Proactivity */}
      <section className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-4 space-y-3 shadow-[var(--shadow-clay)]">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-[14px] font-bold">Live Assist</h3>
        </div>
        <div className="space-y-1.5">
          <p className="text-[12px] text-[var(--ink-muted)]">Default interaction mode</p>
          <div className="grid grid-cols-4 gap-1.5">
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => void setMode(m)}
                className={`rounded-xl py-1.5 text-[11.5px] font-semibold capitalize transition-colors ${
                  controlMode === m
                    ? 'bg-[var(--accent)] text-white'
                    : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <p className="text-[12px] text-[var(--ink-muted)]">Proactivity</p>
          <div className="grid grid-cols-4 gap-1.5">
            {PROACTIVITY.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => void setProactivityLevel(p.id)}
                className={`rounded-xl py-1.5 text-[11px] font-semibold transition-colors ${
                  proactivity === p.id
                    ? 'bg-[var(--accent)]/20 text-[var(--accent)] border border-[var(--accent)]/40'
                    : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)] border border-transparent'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[11px] text-[var(--ink-muted)] space-y-0.5">
          <p><b>Alt+Space</b> toggle Live Bar · <b>Alt+Shift+M</b> switch monitor</p>
          <p><b>PageDown</b> voice on/off · <b>Ctrl+Shift+K</b> kill switch · <b>Ctrl+K</b> palette</p>
        </div>
      </section>

      {/* Saved Routines */}
      <section className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-4 space-y-2.5 shadow-[var(--shadow-clay)]">
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-bold">Saved Routines</h3>
          <span className="text-[11px] text-[var(--ink-muted)]">{routines.length} saved</span>
        </div>
        {statusMsg && (
          <p className="rounded-lg bg-[var(--bg-surface-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink-primary)]">
            {statusMsg}
          </p>
        )}
        {routines.length === 0 ? (
          <p className="text-[12px] text-[var(--ink-muted)]">
            No saved routines yet. Record one with Teach-by-Demonstration.
          </p>
        ) : (
          <div className="space-y-1.5">
            {routines.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-semibold capitalize">{r.name}</p>
                  <p className="text-[10.5px] text-[var(--ink-muted)]">{r.steps.length} steps</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleRunRoutine(r.name)}
                    className="rounded-lg p-1.5 text-[var(--accent)] hover:bg-[var(--accent)]/15"
                    title="Run routine"
                  >
                    <Play className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRoutine(r.name)}
                    className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:text-[var(--danger)]"
                    title="Delete routine"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
