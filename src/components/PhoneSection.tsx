import React, { useEffect, useState } from 'react';
import { Loader2, Smartphone } from 'lucide-react';
import { renderSVG } from 'uqr';

interface PhoneSectionProps {
  agentServerUrl: string;
  deviceToken: string;
}

interface PhoneStatus {
  enabled: boolean;
  links: Array<{ url: string; label: string; secure: boolean }>;
  error?: string;
}

/** Phone access and updates are managed on the PC itself, never from a phone. */
export const isOnHomePc = () =>
  Boolean(window.mochiDesktop) || ['127.0.0.1', 'localhost'].includes(window.location.hostname);

const withoutToken = (url: string) => url.split('/#')[0];

export const PhoneSection: React.FC<PhoneSectionProps> = ({ agentServerUrl, deviceToken }) => {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = async (action?: 'enable' | 'disable' | 'rotate') => {
    const res = await fetch(`${agentServerUrl.trim().replace(/\/+$/, '')}/phone${action ? `/${action}` : ''}`, {
      method: action ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
      },
      ...(action ? { body: '{}' } : {}),
    });
    const data = (await res.json()) as PhoneStatus & { error?: string };
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  };

  useEffect(() => {
    let stale = false;
    call()
      .then((s) => !stale && setStatus(s))
      .catch(() => {});
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `call` only reads these two
  }, [agentServerUrl, deviceToken]);

  const act = async (action: 'enable' | 'disable' | 'rotate') => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await call(action));
      setSelected(0);
    } catch (e) {
      setError(e instanceof TypeError ? "Can't reach Mochi's server. Is it running?" : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const link = status?.links[selected] ?? status?.links[0];
  const quietButton =
    'rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] py-2.5 text-[13px] font-semibold text-[var(--ink-primary)] disabled:opacity-60';

  return (
    <section className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-4 space-y-3 shadow-[var(--shadow-clay)]">
      <div className="flex items-center gap-2">
        <Smartphone className="h-4 w-4 text-[var(--accent)]" />
        <h3 className="text-[14px] font-bold">Mochi on your phone</h3>
      </div>

      {!status?.enabled ? (
        <>
          <p className="text-[12px] text-[var(--ink-muted)]">
            Chat with this PC's Mochi from your phone while both are on the same Wi-Fi. Your PC has to be on.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act('enable')}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] py-2.5 text-[13px] font-semibold text-[var(--accent-ink)] disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Turn on phone access
          </button>
        </>
      ) : (
        <>
          {link ? (
            <>
              <p className="text-[12px] text-[var(--ink-muted)]">
                Scan this with your phone's camera. Anyone who scans it can use Mochi, so don't share it.
              </p>
              <div
                role="img"
                aria-label="Pairing code for your phone"
                className="mx-auto w-[210px] rounded-xl bg-white p-2 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: renderSVG(link.url, { border: 1 }) }}
              />
              {status.links.length > 1 && (
                <label className="block space-y-1 text-[12px] text-[var(--ink-muted)]">
                  <span>If your phone can't open it, try another address</span>
                  <select
                    value={selected}
                    onChange={(e) => setSelected(Number(e.target.value))}
                    className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                  >
                    {status.links.map((l, i) => (
                      <option key={l.url} value={i}>
                        {withoutToken(l.url)} ({l.label})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="text-[12px] text-[var(--ink-muted)]">
                {link.secure
                  ? 'This address is encrypted, so you can also install Mochi from your phone’s browser menu.'
                  : 'If Windows asks, allow private networks. This link is not encrypted, so use it only on Wi-Fi you trust.'}
              </p>
            </>
          ) : (
            <p className="text-[12px] text-[var(--ink-muted)]">
              {status.error ?? "This PC isn't on a home network right now. Connect it to Wi-Fi or a cable, then open this page again."}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={busy} onClick={() => void act('rotate')} className={quietButton}>
              Disconnect phones
            </button>
            <button type="button" disabled={busy} onClick={() => void act('disable')} className={quietButton}>
              Turn off
            </button>
          </div>
        </>
      )}
      {error && <p className="text-[12px] text-[var(--danger)]">{error}</p>}
    </section>
  );
};
