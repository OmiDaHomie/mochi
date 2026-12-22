import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import type { ChatFn } from '../src/ollama.ts';
import { createApp } from '../src/server.ts';

const TOKEN = 'test-token-123';
const reply = JSON.stringify({ say: 'Hello there.', cards: [], chips: ['More', 'Less'] });
const chat: ChatFn = async () => ({ role: 'assistant', content: reply });
const app = createApp(
  { db: openDb(':memory:'), chat },
  { deviceToken: TOKEN, corsOrigin: 'https://phone.example', ollamaUrl: 'http://127.0.0.1:9', model: 'm' },
);
let base = '';

beforeAll(async () => {
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => void app.close());

const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

describe('auth', () => {
  it('rejects missing and wrong tokens', async () => {
    expect((await fetch(`${base}/threads`)).status).toBe(401);
    expect((await fetch(`${base}/threads`, { headers: { Authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await fetch(`${base}/chat`, { method: 'POST', body: '{"text":"hi"}' })).status).toBe(401);
  });

  it('allows CORS preflight without a token', async () => {
    const res = await fetch(`${base}/chat`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://phone.example');
  });

  it('accepts the right token and streams SSE from /chat', async () => {
    const res = await fetch(`${base}/chat`, { method: 'POST', headers: auth, body: JSON.stringify({ text: 'hi' }) });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const body = await res.text();
    expect(body).toContain('event: say\ndata: {"text":"Hello there."}');
    expect(body).toContain('event: chips\ndata: {"chips":["More","Less"]}');
    expect(body).toMatch(/event: done\ndata: {"threadId":"[^"]+","status":"complete"}/);

    const threads = await (await fetch(`${base}/threads`, { headers: auth })).json();
    expect(threads).toHaveLength(1);
    const thread = await (await fetch(`${base}/threads/${threads[0].id}`, { headers: auth })).json();
    expect(thread.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect((await fetch(`${base}/approvals/nope`, { method: 'POST', headers: auth, body: '{"approve":true}' })).status).toBe(404);

    const delRes = await fetch(`${base}/threads/${threads[0].id}`, { method: 'DELETE', headers: auth });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true, id: threads[0].id });
    const afterDel = await (await fetch(`${base}/threads`, { headers: auth })).json();
    expect(afterDel).toHaveLength(0);
    expect((await fetch(`${base}/threads/${threads[0].id}`, { method: 'DELETE', headers: auth })).status).toBe(404);
  });

  it('rejects disallowed Origin and non-JSON POST bodies', async () => {
    const badOrigin = await fetch(`${base}/threads`, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);

    const badCt = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'text/plain' },
      body: '{"text":"hi"}',
    });
    expect(badCt.status).toBe(415);
  });

  it('refuses to start on a non-loopback BIND without DEVICE_TOKEN and auto-generates a loopback token', () => {
    expect(() => loadConfig({ BIND: '100.64.0.5' })).toThrow(/DEVICE_TOKEN/);
    expect(loadConfig({ DEVICE_TOKEN_PATH: '.device-token-test' }).deviceToken).toMatch(/^[a-f0-9]{64}$/);
    expect(loadConfig({ BIND: '100.64.0.5', DEVICE_TOKEN: 'x' }).bind).toBe('100.64.0.5');
    expect(() => loadConfig({ TLS_CERT: 'cert.pem' })).toThrow(/TLS_CERT and TLS_KEY/);
    const tlsCfg = loadConfig({ TLS_CERT: 'cert.pem', TLS_KEY: 'key.pem', PUBLIC_HOST: 'mochi.ts.net' });
    expect(tlsCfg.corsOrigin).toBe('https://127.0.0.1:8787');
    expect(tlsCfg.publicHost).toBe('mochi.ts.net');
  });

  it('rejects disallowed Host headers with 403 (DNS rebinding guard)', async () => {
    const port = (app.address() as AddressInfo).port;
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path: '/health', method: 'GET', headers: { Host: 'evil.example:8787', ...auth } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('requires start-session nonce on /auth/google/start and validates OAuth state on callback', async () => {
    expect((await fetch(`${base}/auth/google/start?token=${TOKEN}`)).status).toBe(401);
    expect((await fetch(`${base}/auth/google/start?nonce=invalid`)).status).toBe(401);

    const sessionRes = await fetch(`${base}/auth/google/start-session`, {
      method: 'POST',
      headers: auth,
      body: '{}',
    });
    expect(sessionRes.status).toBe(200);
    const session = await sessionRes.json();
    expect(session.startUrl).toContain('/auth/google/start?nonce=');

    const cbMissingState = await fetch(`${base}/auth/google/callback?code=abc`);
    expect(cbMissingState.status).toBe(400);
    expect(await cbMissingState.text()).toContain('Invalid or expired OAuth state');

    const cbBadState = await fetch(`${base}/auth/google/callback?code=abc&state=forged`);
    expect(cbBadState.status).toBe(400);
  });
});
