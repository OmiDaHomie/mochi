import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server.ts';

const TOKEN = 'task-test-token';
const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
const db = openDb(':memory:');
const app = createApp(
  { db, chat: async () => ({ role: 'assistant', content: '' }) },
  { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'm' },
);
let base = '';

beforeAll(async () => {
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => void app.close());

describe('/memory', () => {
  it('lists and deletes memory entries', async () => {
    db.prepare("INSERT INTO memory (key, value, updated_at) VALUES ('tea', 'sencha', 1)").run();
    const mems = await (await fetch(`${base}/memory`, { headers: auth })).json();
    expect(mems.some((m: { key: string; value: string }) => m.key === 'tea' && m.value === 'sencha')).toBe(true);

    const del = await fetch(`${base}/memory/tea`, { method: 'DELETE', headers: auth });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/memory/tea`, { method: 'DELETE', headers: auth })).status).toBe(404);
  });
});
