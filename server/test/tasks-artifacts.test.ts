import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { openDb, type StoredMessage } from '../src/db.ts';
import type { ChatFn } from '../src/ollama.ts';
import { createApp } from '../src/server.ts';

const TOKEN = 'task-test-token';
const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
const FINAL = JSON.stringify({ say: 'All set.', cards: [], chips: ['Done'] });

let handler: ChatFn = async () => ({ role: 'assistant', content: FINAL });
const db = openDb(':memory:');
const app = createApp(
  { db, chat: (req) => handler(req) },
  { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'm' },
);
let base = '';

beforeAll(async () => {
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => void app.close());

async function waitFor<T>(fn: () => Promise<T>, pred: (v: T) => boolean, ms = 1500): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (pred(v)) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  return fn();
}

describe('/tasks lifecycle', () => {
  it('creates a background task (202), runs tools, and finishes as done', async () => {
    const script: StoredMessage[] = [
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'remember', arguments: { key: 'tea', value: 'sencha' } } }] },
      { role: 'assistant', content: FINAL },
    ];
    handler = async () => script.shift() ?? { role: 'assistant', content: FINAL };

    const res = await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Save tea pref', prompt: 'Remember I like sencha' }),
    });
    expect(res.status).toBe(202);
    const created = await res.json();
    expect(created).toMatchObject({ title: 'Save tea pref', status: 'running' });

    const tasks = await waitFor(
      async () => (await fetch(`${base}/tasks`, { headers: auth })).json() as Promise<Array<Record<string, unknown>>>,
      (list) => list.find((t) => t.id === created.id)?.status === 'done',
    );
    const doneTask = tasks.find((t) => t.id === created.id)!;
    expect(doneTask.status).toBe('done');
    expect(doneTask.done).toBe(true);
    expect(doneTask.result).toBe('All set.');
    expect(Array.isArray(doneTask.steps)).toBe(true);
  });

  it('pauses on approval and resumes via POST /approvals/:id as SSE', async () => {
    const script: StoredMessage[] = [
      {
        role: 'assistant',
        content: 'Need OK',
        tool_calls: [{ function: { name: 'request_approval', arguments: { action: 'Send note', detail: 'to Sam' } } }],
      },
      { role: 'assistant', content: FINAL },
    ];
    handler = async () => script.shift() ?? { role: 'assistant', content: FINAL };

    const res = await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Note Sam', prompt: 'Send a note to Sam' }),
    });
    expect(res.status).toBe(202);
    const created = await res.json();

    const tasks = await waitFor(
      async () => (await fetch(`${base}/tasks`, { headers: auth })).json() as Promise<Array<Record<string, unknown>>>,
      (list) => list.find((t) => t.id === created.id)?.status === 'paused',
    );
    expect(tasks.find((t) => t.id === created.id)?.status).toBe('paused');

    const approvals = await (await fetch(`${base}/approvals`, { headers: auth })).json();
    expect(approvals).toHaveLength(1);

    const sseRes = await fetch(`${base}/approvals/${approvals[0].id}`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ approve: true }),
    });
    expect(sseRes.headers.get('content-type')).toBe('text/event-stream');
    const sseText = await sseRes.text();
    expect(sseText).toContain('event: say\ndata: {"text":"All set."}');
    expect(sseText).toContain('"status":"complete"');

    const after = (await (await fetch(`${base}/tasks`, { headers: auth })).json()) as Array<Record<string, unknown>>;
    expect(after.find((t) => t.id === created.id)?.status).toBe('done');
  });

  it('cancels a running task via POST /tasks/:id/cancel', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    handler = async () => {
      await gate;
      return { role: 'assistant', content: FINAL };
    };

    const res = await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Slow task', prompt: 'Take a while' }),
    });
    const created = await res.json();

    const cancelRes = await fetch(`${base}/tasks/${created.id}/cancel`, { method: 'POST', headers: auth });
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).status).toBe('cancelled');
    release();
    await new Promise((r) => setTimeout(r, 30));

    const again = await fetch(`${base}/tasks/${created.id}/cancel`, { method: 'POST', headers: auth });
    expect(again.status).toBe(409);
  });
});

describe('/artifacts and /memory CRUD', () => {
  it('creates, lists, and deletes artifacts', async () => {
    const createRes = await fetch(`${base}/artifacts`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Packing list', content: 'Passport, charger', kind: 'list' }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created).toMatchObject({ title: 'Packing list', kind: 'list', content: 'Passport, charger' });

    const list = await (await fetch(`${base}/artifacts`, { headers: auth })).json();
    expect(list.some((a: { id: string }) => a.id === created.id)).toBe(true);

    const del = await fetch(`${base}/artifacts/${created.id}`, { method: 'DELETE', headers: auth });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/artifacts/${created.id}`, { method: 'DELETE', headers: auth })).status).toBe(404);
  });

  it('lists and deletes memory entries', async () => {
    const mems = await (await fetch(`${base}/memory`, { headers: auth })).json();
    expect(mems.some((m: { key: string; value: string }) => m.key === 'tea' && m.value === 'sencha')).toBe(true);

    const del = await fetch(`${base}/memory/tea`, { method: 'DELETE', headers: auth });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/memory/tea`, { method: 'DELETE', headers: auth })).status).toBe(404);
  });
});
