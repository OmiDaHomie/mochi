import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('node:os', async (load) => {
  const real = await load<typeof import('node:os')>();
  const lan = (address: string) => [{ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null }];
  return { ...real, networkInterfaces: () => ({ 'vEthernet (WSL)': lan('172.20.0.1'), 'Wi-Fi': lan('192.168.1.20'), Public: lan('8.8.8.8') }) };
});

import { openDb } from '../src/db.ts';
import { createPhoneAccess, homeNetworkAddresses, isHomeNetworkPeer, type PhoneAccess } from '../src/phoneAccess.ts';
import { createApp } from '../src/server.ts';

const PC = 'pc-token';
let dir: string;
let port: number;
let mainPort: number;
let phone: PhoneAccess;
let app: Server;

const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

/** Raw request, because fetch won't let a test choose the Host header. */
const call = (path: string, o: { token?: string; host?: string; method?: string; port?: number } = {}) =>
  new Promise<number>((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: o.port ?? port,
        path,
        method: o.method ?? 'GET',
        headers: { Host: o.host ?? '192.168.1.20', 'Content-Type': 'application/json', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
      },
      (res) => (res.resume(), done(res.statusCode ?? 0)),
    );
    req.on('error', fail);
    req.end(o.method && o.method !== 'GET' ? '{}' : undefined);
  });
const make = () => createPhoneAccess({ port, statePath: join(dir, 'phone.json'), listenHost: '127.0.0.1', publicHost: 'pc.example.ts.net' });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mochi-phone-'));
  port = await freePort();
  phone = make();
  app = createApp(
    { db: openDb(':memory:'), chat: async () => ({ role: 'assistant', content: 'ok' }) },
    { deviceToken: PC, corsOrigin: 'http://127.0.0.1:1', ollamaUrl: 'http://127.0.0.1:9', model: 'm', publicHost: 'pc.example.ts.net', phoneAccess: phone },
  );
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  mainPort = (app.address() as AddressInfo).port;
});
afterEach(async () => {
  await phone.disable();
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('phone access', () => {
  it('is off until enabled, and off again when disabled', async () => {
    expect(phone.status()).toEqual({ enabled: false, links: [] });
    await expect(call('/notes')).rejects.toThrow();
    await phone.enable();
    const token = phone.token()!;
    expect(await call('/notes', { token })).toBe(200);
    await phone.disable();
    await expect(call('/notes', { token })).rejects.toThrow();
    expect(await call('/notes', { token, port: mainPort, host: '127.0.0.1' })).toBe(401);
  });

  it('never accepts the PC token, or no token, over the network', async () => {
    await phone.enable();
    expect(await call('/notes', { token: PC })).toBe(401);
    expect(await call('/notes')).toBe(401);
  });

  it('keeps safety, credentials, updates and pairing on the PC, on either route in', async () => {
    await phone.enable();
    const token = phone.token()!;
    for (const path of ['/pc/safety', '/pc/live/permissions', '/pc/live/toggle', '/pc/voice/start', '/pc/voice/stop', '/auth/google/credentials', '/update/apply', '/phone/rotate', '/phone/disable']) {
      expect(await call(path, { token, method: 'POST' }), path).toBe(403);
      expect(await call(path, { token, method: 'POST', port: mainPort, host: 'pc.example.ts.net' }), path).toBe(403);
    }
    expect(await call('/phone', { token })).toBe(403);
    expect(await call('/pc/status', { token })).toBe(200);
    expect(await call('/phone', { token: PC, port: mainPort, host: '127.0.0.1' })).toBe(200);
  });

  it('answers only to its own addresses', async () => {
    await phone.enable();
    expect(await call('/notes', { token: phone.token()!, host: 'evil.test' })).toBe(403);
  });

  it('disconnecting phones replaces the token', async () => {
    await phone.enable();
    const old = phone.token()!;
    await phone.rotate();
    expect(await call('/notes', { token: old })).toBe(401);
    expect(await call('/notes', { token: phone.token()! })).toBe(200);
  });

  it('comes back after a restart with the same token', async () => {
    await phone.enable();
    expect(make().token()).toBe(phone.token());
  });

  it('offers the encrypted address first, then real network cards before virtual ones', async () => {
    const { links } = await phone.enable();
    expect(links.map((l) => l.url.split('/#')[0])).toEqual(['https://pc.example.ts.net', `http://192.168.1.20:${port}`, `http://172.20.0.1:${port}`]);
    expect(homeNetworkAddresses(networkInterfaces())).toHaveLength(2);
    expect(isHomeNetworkPeer('::ffff:192.168.1.5')).toBe(true);
    expect(isHomeNetworkPeer('8.8.8.8')).toBe(false);
  });
});
