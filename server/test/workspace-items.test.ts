import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { saveRoutine } from '../src/routines.ts';
import { createApp } from '../src/server.ts';

describe('Notes, Ideas, Tasks & Routines HTTP CRUD', () => {
  const TOKEN = 'ws-crud-token';
  const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const db = openDb(':memory:');
  const app = createApp(
    { db, chat: async () => ({ role: 'assistant', content: 'ok' }), pcAdapter: {} as never },
    { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'qwen3:14b' },
  );
  let base = '';

  beforeAll(async () => {
    saveRoutine(db, 'morning check', [{ tool: 'clock', args: {} }]);
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });
  afterAll(() => void app.close());

  it('creates, updates, pins, promotes, and deletes notes & ideas', async () => {
    const createRes = await fetch(`${base}/notes`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'idea', title: 'Local OCR shortcut', body: 'Alt+O', tags: ['live'] }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).note;
    expect(created.kind).toBe('idea');
    expect(created.tags).toEqual(['live']);

    const patchRes = await fetch(`${base}/notes/${created.id}`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ title: 'Local OCR hotkey', pinned: true }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()).note;
    expect(updated.title).toBe('Local OCR hotkey');
    expect(updated.pinned).toBe(true);

    const promoteRes = await fetch(`${base}/notes/${created.id}/promote`, {
      method: 'POST',
      headers: auth,
      body: '{}',
    });
    expect(promoteRes.status).toBe(201);
    const promotedTask = (await promoteRes.json()).task;
    expect(promotedTask.title).toBe('Local OCR hotkey');

    const delRes = await fetch(`${base}/notes/${created.id}`, { method: 'DELETE', headers: auth });
    expect(delRes.status).toBe(200);
    const listAfter = await (await fetch(`${base}/notes`, { headers: auth })).json();
    expect(listAfter.notes).toHaveLength(0);
  });

  it('creates, toggles, edits, and deletes workspace tasks', async () => {
    const createRes = await fetch(`${base}/workspace/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Buy oolong tea', priority: 'high', dueDate: '2026-12-25' }),
    });
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()).task;
    expect(task.priority).toBe('high');

    const patchRes = await fetch(`${base}/workspace/tasks/${task.id}`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ done: true, title: 'Buy roasted oolong tea' }),
    });
    const patched = (await patchRes.json()).task;
    expect(patched.done).toBe(true);
    expect(patched.title).toBe('Buy roasted oolong tea');

    const delRes = await fetch(`${base}/workspace/tasks/${task.id}`, { method: 'DELETE', headers: auth });
    expect(delRes.status).toBe(200);
  });

  it('lists, runs, and deletes saved routines', async () => {
    const listRes = await (await fetch(`${base}/routines`, { headers: auth })).json();
    expect(listRes.routines).toHaveLength(1);

    const runRes = await (
      await fetch(`${base}/routines/${encodeURIComponent('morning check')}/run`, {
        method: 'POST',
        headers: auth,
        body: '{}',
      })
    ).json();
    expect(runRes.ok).toBe(true);

    const delRes = await fetch(`${base}/routines/${encodeURIComponent('morning check')}`, {
      method: 'DELETE',
      headers: auth,
    });
    expect(delRes.status).toBe(200);
    const listAfter = await (await fetch(`${base}/routines`, { headers: auth })).json();
    expect(listAfter.routines).toHaveLength(0);
  });
});
