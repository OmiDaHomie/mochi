import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { isPrivateOrLocalIp } from './pc/browser.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface PhoneStatus {
  enabled: boolean;
  /** Pairing links, best guess first. Each carries the phone token. */
  links: Array<{ url: string; label: string; secure: boolean }>;
  error?: string;
}

export interface PhoneAccess {
  attach(handler: Handler): void;
  /** Reopens the listener if phone access was on last time. */
  resume(): Promise<void>;
  enable(): Promise<PhoneStatus>;
  disable(): Promise<PhoneStatus>;
  /** New token: every paired phone has to scan again. */
  rotate(): Promise<PhoneStatus>;
  status(): PhoneStatus;
  /** The token phones use, or null while phone access is off. Never the PC's own token. */
  token(): string | null;
}

/** Adapters that belong to virtual machines, containers or VPNs rather than the home network. */
const VIRTUAL_ADAPTER_RE = /vethernet|wsl|docker|virtualbox|vmware|vbox|hyper-v|^br-|^veth|loopback|zerotier|wireguard/i;

export function homeNetworkAddresses(interfaces = networkInterfaces()): Array<{ address: string; label: string }> {
  return Object.entries(interfaces)
    .flatMap(([name, addrs]) => (addrs ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivateOrLocalIp(a.address) && !a.address.startsWith('169.254.'))
    .map((a) => ({ address: a.address, label: a.name, rank: VIRTUAL_ADAPTER_RE.test(a.name) ? 2 : a.address.startsWith('192.168.') ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ address, label }) => ({ address, label }));
}

/** True for connections from this home network. Anything arriving from a public address is dropped. */
export function isHomeNetworkPeer(address: string | undefined): boolean {
  return Boolean(address) && isPrivateOrLocalIp(address!);
}

export function createPhoneAccess(opts: {
  port: number;
  publicHost?: string;
  statePath?: string;
  listenHost?: string;
}): PhoneAccess {
  const statePath = opts.statePath ?? resolve(import.meta.dirname, '..', 'phone-access.json');
  let handler: Handler | null = null;
  let server: Server | null = null;
  let error: string | undefined;
  let state: { enabled: boolean; token: string } = { enabled: false, token: '' };
  try {
    if (existsSync(statePath)) {
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<typeof state>;
      if (typeof saved.token === 'string' && saved.token.length >= 32) state = { enabled: Boolean(saved.enabled), token: saved.token };
    }
  } catch {
    // An unreadable file means phones pair again.
  }
  const save = () => writeFileSync(statePath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
  const newToken = () => randomBytes(32).toString('hex');

  const open = () =>
    new Promise<void>((done) => {
      if (server || !handler) return done();
      const s = createServer((req, res) => {
        if (!isHomeNetworkPeer(req.socket.remoteAddress)) return void res.destroy();
        handler!(req, res);
      });
      s.once('error', (e: NodeJS.ErrnoException) => {
        error = e.code === 'EADDRINUSE' ? `Port ${opts.port} is already in use.` : e.message;
        server = null;
        done();
      });
      s.listen(opts.port, opts.listenHost ?? '0.0.0.0', () => {
        error = undefined;
        done();
      });
      server = s;
    });
  const close = () =>
    new Promise<void>((done) => {
      const s = server;
      server = null;
      if (!s) return done();
      s.close(() => done());
      s.closeAllConnections(); // open chat streams would otherwise keep a phone connected
    });

  const status = (): PhoneStatus => {
    if (!state.enabled) return { enabled: false, links: [] };
    const hash = `/#token=${state.token}`;
    const lan = server
      ? homeNetworkAddresses().map((a) => ({ url: `http://${a.address}:${opts.port}${hash}`, label: a.label, secure: false }))
      : [];
    const remote = opts.publicHost ? [{ url: `https://${opts.publicHost}${hash}`, label: opts.publicHost, secure: true }] : [];
    return { enabled: true, links: [...remote, ...lan], ...(error ? { error } : {}) };
  };

  return {
    attach(h) {
      handler = h;
    },
    async resume() {
      if (state.enabled) await open();
    },
    async enable() {
      state = { enabled: true, token: state.token || newToken() };
      save();
      await open();
      return status();
    },
    async disable() {
      state = { enabled: false, token: newToken() };
      save();
      await close();
      return status();
    },
    async rotate() {
      state = { ...state, token: newToken() };
      save();
      server?.closeAllConnections();
      return status();
    },
    status,
    token: () => (state.enabled ? state.token : null),
  };
}
