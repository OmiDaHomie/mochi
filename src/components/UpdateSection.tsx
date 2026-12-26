import React, { useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import {
  applyUpdate,
  checkForUpdate,
  getUpdateStatus,
  waitForUpdateResult,
  type UpdateStatus,
} from '../lib/updateClient';

interface UpdateSectionProps {
  agentServerUrl: string;
  deviceToken: string;
}

type Phase = 'idle' | 'checking' | 'checked' | 'updating';

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

/** The offline cache still holds the old version, so drop it or the reload would show that one again. */
async function reloadFresh() {
  try {
    const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(workers.map((w) => w.unregister()));
    if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch {
    // Reload anyway; the new service worker takes over a moment later.
  }
  window.location.reload();
}

export const UpdateSection: React.FC<UpdateSectionProps> = ({ agentServerUrl, deviceToken }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    getUpdateStatus(agentServerUrl, deviceToken)
      .then((s) => !stale && setStatus(s))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [agentServerUrl, deviceToken]);

  const handleCheck = async () => {
    setPhase('checking');
    setError(null);
    try {
      setStatus(await checkForUpdate(agentServerUrl, deviceToken));
      setPhase('checked');
    } catch (e) {
      setError(e instanceof TypeError ? "Can't reach Mochi's server. Is it running?" : (e as Error).message);
      setPhase('idle');
    }
  };

  const handleUpdate = async () => {
    setPhase('updating');
    setError(null);
    try {
      const desktop = window.mochiDesktop;
      const pid = desktop?.quitForUpdate ? await desktop.getPid?.() : undefined;
      const since = status?.lastResult?.finishedAt ?? 0;
      await applyUpdate(agentServerUrl, deviceToken, pid);
      if (pid) {
        await desktop?.quitForUpdate?.();
        return;
      }
      const done = await waitForUpdateResult(agentServerUrl, deviceToken, since);
      if (done?.lastResult?.ok) {
        await reloadFresh();
        return;
      }
      if (done) setStatus(done);
      else setError('Mochi has not come back yet. Look at server/logs/update.log on your PC.');
      setPhase('idle');
    } catch (e) {
      setError((e as Error).message);
      setPhase('checked');
    }
  };

  const updateReady = phase === 'checked' && Boolean(status?.canUpdate);
  const busy = phase === 'checking' || phase === 'updating';

  return (
    <section className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-4 space-y-3 shadow-[var(--shadow-clay)]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Download className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-[14px] font-bold">Updates</h3>
        </div>
        {status?.current && (
          <span className="text-[11px] text-[var(--ink-muted)]">
            {status.current.sha} · {formatDate(status.current.date)}
          </span>
        )}
      </div>

      <div aria-live="polite" className="space-y-2 text-[12px] text-[var(--ink-muted)]">
        {phase === 'updating' ? (
          <p>Updating. Mochi closes, installs the new version and opens again by itself. This can take a few minutes.</p>
        ) : updateReady && status ? (
          <>
            <p className="font-semibold text-[var(--ink-primary)]">
              {status.behind === 1 ? '1 new change' : `${status.behind} new changes`}
            </p>
            <ul className="max-h-[140px] list-disc space-y-1 overflow-y-auto pl-4">
              {status.commits.map((c) => (
                <li key={c.sha} className="break-words">{c.subject}</li>
              ))}
            </ul>
            <p>Mochi will close while it updates. Your chats, notes and settings stay as they are.</p>
          </>
        ) : status?.reason ? (
          <p>{status.reason}</p>
        ) : phase === 'checked' ? (
          <p>You have the latest version.</p>
        ) : status?.lastResult ? (
          <p className={status.lastResult.ok ? '' : 'text-[var(--danger)]'}>{status.lastResult.message}</p>
        ) : (
          <p>Checking contacts GitHub. Mochi never checks on its own.</p>
        )}
        {error && <p className="text-[var(--danger)]">{error}</p>}
      </div>

      <button
        type="button"
        disabled={busy}
        onClick={() => void (updateReady ? handleUpdate() : handleCheck())}
        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] py-2.5 text-[13px] font-semibold text-[var(--accent-ink)] transition-opacity disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : updateReady ? <Download className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" />}
        {phase === 'checking' ? 'Checking…' : phase === 'updating' ? 'Updating…' : updateReady ? 'Update and restart' : 'Check for updates'}
      </button>
    </section>
  );
};
