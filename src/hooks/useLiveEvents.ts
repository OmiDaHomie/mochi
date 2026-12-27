import { useEffect, useRef } from 'react';
import type { AppSettings } from '../types';
import { serverHeaders, serverUrl } from '../lib/agentClient';

interface LiveEvent {
  kind?: string;
  active?: boolean;
  title?: string;
  message?: string;
}

interface Handlers {
  onLive: (active: boolean) => void;
  /** The emergency stop went on or off, here or anywhere else. */
  onKill: (active: boolean) => void;
  onNotify: (notice: { title: string; message: string }) => void;
}

/** Follows what happens on the PC for as long as the app is open, whichever screen is showing. */
export function useLiveEvents(
  { useAgentServer, agentServerUrl, deviceToken }: Pick<AppSettings, 'useAgentServer' | 'agentServerUrl' | 'deviceToken'>,
  handlers: Handlers,
) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    if (!useAgentServer) return;
    const base = serverUrl(agentServerUrl);
    const headers = serverHeaders(deviceToken);
    const ctrl = new AbortController();
    let timer: number | null = null;

    const sync = async () => {
      try {
        const res = await fetch(`${base}/pc/live/config`, { headers, signal: ctrl.signal });
        if (!res.ok) return;
        const now = (await res.json()) as { active?: boolean; killSwitchActive?: boolean };
        if (typeof now.active === 'boolean') latest.current.onLive(now.active);
        if (typeof now.killSwitchActive === 'boolean') latest.current.onKill(now.killSwitchActive);
      } catch {
        // Offline. The next connection asks again.
      }
    };

    const handle = (ev: LiveEvent) => {
      if (ev.kind === 'live_mode') latest.current.onLive(Boolean(ev.active));
      else if (ev.kind === 'kill') latest.current.onKill(Boolean(ev.active));
      else if (ev.kind === 'notify') latest.current.onNotify({ title: ev.title ?? 'Mochi', message: ev.message ?? '' });
    };

    const connect = async () => {
      try {
        const res = await fetch(`${base}/pc/overlay/stream`, { headers: { ...headers, Accept: 'text/event-stream' }, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        void sync();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            try {
              handle(JSON.parse(line.slice(5)) as LiveEvent);
            } catch {
              // Ignore a malformed line
            }
          }
        }
      } catch {
        // Offline or closed
      }
      if (!ctrl.signal.aborted) timer = window.setTimeout(() => void connect(), 3000);
    };

    const onFocus = () => void sync();
    window.addEventListener('focus', onFocus);
    void connect();
    return () => {
      window.removeEventListener('focus', onFocus);
      if (timer !== null) window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [useAgentServer, agentServerUrl, deviceToken]);
}
