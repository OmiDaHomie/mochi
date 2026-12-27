import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resumeApproval, runChat, threadView, type AgentEvent } from '../src/agent.ts';
import { openDb, type StoredMessage } from '../src/db.ts';
import type { ChatFn } from '../src/ollama.ts';
import type { PlatformAdapter, WindowTarget } from '../src/pc/platform.ts';
import { defaultSafetyConfig, isKillSwitchActive, resetKillSwitch, triggerKillSwitch } from '../src/pc/safety.ts';
import { createReminder, listReminders, nextOccurrence, processDueReminders } from '../src/reminders.ts';
import { createApp, type AppConfig } from '../src/server.ts';
import { createSettings } from '../src/settings.ts';
import { handleTelegramUpdate } from '../src/telegram.ts';
import { listNotes, listWorkspaceTasks } from '../src/workspaceItems.ts';

const TOKEN = 'promise-token';
const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
const dir = mkdtempSync(join(tmpdir(), 'mochi-promises-'));
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
  resetKillSwitch();
});
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const say = (content: string): StoredMessage => ({ role: 'assistant', content });
const use = (name: string, args: Record<string, unknown>): StoredMessage => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ function: { name, arguments: args } }],
});
const scripted = (...replies: StoredMessage[]): ChatFn => async () => replies.shift() ?? say('Done.');

async function serve(chat: ChatFn, extra: Partial<AppConfig> = {}, deps: Record<string, unknown> = {}) {
  const db = openDb(':memory:');
  const app = createApp({ db, chat, ...deps }, { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'm', ...extra });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown = {}) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = async (path: string) => (await fetch(base + path, { headers })).json();
  return { db, post, get };
}

/** A PC with one window open behind Mochi. Records what reaches it. */
function fakePc(window: WindowTarget | null = { handle: '42', app: 'notepad', title: 'List - Notepad' }) {
  const did: string[] = [];
  const pc = {
    typingTarget: async () => window,
    focusWindow: async (h: string) => (did.push(`focus ${h}`), h === '42'),
    typeText: async (t: string) => (did.push(`type ${t}`), { ok: true, message: 'Typed.' }),
    pressKeys: async (k: string) => (did.push(`press ${k}`), { ok: true, message: 'Pressed.' }),
  } as unknown as PlatformAdapter;
  return { pc, did };
}

describe('tasks and notes land where people can see them', () => {
  it('puts a task from chat on the Tasks screen, on the right day', async () => {
    const db = openDb(':memory:');
    const chat = scripted(use('add_task', { title: 'Call Ana', due: '2027-01-05T09:00:00Z' }), use('save_artifact', { title: 'Plan', content: 'Step one' }));
    await runChat({ db, chat }, { text: 'please note these two things' }, () => {});
    expect(listWorkspaceTasks(db)).toMatchObject([{ title: 'Call Ana', dueDate: '2027-01-05' }]);
    expect(listNotes(db)).toMatchObject([{ title: 'Plan', body: 'Step one' }]);
  });

  it('brings over what ended up in the old hidden lists, once', () => {
    const path = join(dir, 'old.db');
    openDb(path).close();
    const old = new DatabaseSync(path);
    old.exec(`PRAGMA user_version = 0;
      INSERT INTO tasks (id, title, done, due, prompt, created_at) VALUES ('t1', 'Lost task', 0, '2027-01-02', NULL, 1), ('t2', 'Model run', 0, NULL, 'do it', 1);
      INSERT INTO artifacts (id, title, kind, content, created_at) VALUES ('a1', 'Lost note', 'note', 'hello', 1);
      INSERT INTO goals (id, title, status, steps_json, created_at, updated_at) VALUES ('g1', 'Run 5k', 'active', '[{"text":"Shoes","done":true}]', 1, 1);`);
    old.close();
    let db = openDb(path);
    expect(listWorkspaceTasks(db).map((t) => t.title)).toEqual(['Lost task']);
    expect(listNotes(db).map((n) => [n.title, n.body]).sort()).toEqual([['Lost note', 'hello'], ['Run 5k', '[x] Shoes']]);
    // Deleting one must stick after a restart.
    db.exec('DELETE FROM workspace_tasks');
    db.close();
    db = openDb(path);
    expect(listWorkspaceTasks(db)).toEqual([]);
    db.close();
  });
});

describe('stop', () => {
  it('ends the work on the PC and keeps what was already written', async () => {
    let signal: AbortSignal | undefined;
    const chat: ChatFn = (req) =>
      new Promise((_, fail) => {
        signal = req.signal;
        req.onToken?.('Once upon');
        req.signal?.addEventListener('abort', () => fail(new Error('aborted')));
      });
    const { post, get } = await serve(chat);
    const reply = post('/chat', { text: 'tell me a long story', runId: 'r1' }).then((r) => r.text());
    await expect.poll(() => signal).toBeDefined();
    expect(await (await post('/chat/stop', { runId: 'someone-else' })).json()).toMatchObject({ stopped: false });
    expect(signal?.aborted).toBe(false);
    expect(await (await post('/chat/stop', { runId: 'r1' })).json()).toMatchObject({ stopped: true });
    expect(await reply).toContain('"status":"complete"');
    const [{ id }] = await get('/threads');
    expect(JSON.parse((await get(`/threads/${id}`)).messages.at(-1).content).say).toBe('Once upon');
  });

  it('keeps going when the phone merely closes the connection', async () => {
    let finish!: () => void;
    let signal: AbortSignal | undefined;
    const chat: ChatFn = (req) => new Promise((ok) => ((signal = req.signal), (finish = () => ok(say('Still here.')))));
    const { post, get } = await serve(chat);
    void post('/chat', { text: 'think about it' }).then((r) => r.body?.cancel());
    await expect.poll(() => signal).toBeDefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(signal?.aborted).toBe(false);
    finish();
    const [{ id }] = await get('/threads');
    await expect.poll(async () => (await get(`/threads/${id}`)).messages.length).toBe(2);
  });
});

describe('questions show what will happen, and where', () => {
  const ask = async (tool: string, args: Record<string, unknown>, pc = fakePc()) => {
    const db = openDb(':memory:');
    const events: AgentEvent[] = [];
    const deps = { db, chat: scripted(use(tool, args)), pcAdapter: pc.pc, auditLogPath: join(dir, 'a.log') };
    const res = await runChat(deps, { text: 'please do the thing we said' }, (e) => events.push(e));
    const card = events.find((e) => e.event === 'card')?.data as { id: string; action: string; detail: string } | undefined;
    return { db, deps, res, card, did: pc.did };
  };

  it.each([
    ['pc_type_text', { text: 'rm -rf everything' }, 'Type into "List - Notepad"', 'rm -rf everything'],
    ['pc_press_keys', { keys: '^+s{ENTER}' }, 'Press Ctrl+Shift+S, Enter in "List - Notepad"', ''],
    ['pc_clipboard_write', { text: 'secret plan' }, 'Copy text to your clipboard', 'secret plan'],
    ['browser_fill', { field: 'Email', value: 'me@example.com' }, 'Fill "Email" in the browser', 'me@example.com'],
    ['create_event', { summary: 'Dentist', startIso: '2027-01-05T09:00:00Z' }, 'Create event', 'Summary: Dentist'],
  ])('%s', async (tool, args, action, detail) => {
    const { card } = await ask(tool, args);
    expect(card?.action).toBe(action);
    expect(card?.detail).toContain(detail);
  });

  it('types into the window it named, not into Mochi', async () => {
    const { deps, card, did } = await ask('pc_type_text', { text: 'milk' });
    expect(did).toEqual([]);
    await resumeApproval(deps, card!.id, true, () => {});
    expect(did).toEqual(['focus 42', 'type milk']);
  });

  it('types nothing when that window is gone, or when there is none', async () => {
    const gone = fakePc({ handle: '7', app: 'notepad', title: 'Closed' });
    const a = await ask('pc_type_text', { text: 'milk' }, gone);
    await resumeApproval(a.deps, a.card!.id, true, () => {});
    expect(gone.did).toEqual(['focus 7']);
    const none = fakePc(null);
    const b = await ask('pc_type_text', { text: 'milk' }, none);
    await resumeApproval(b.deps, b.card!.id, true, () => {});
    expect(none.did).toEqual([]);
  });

  it('refuses to type into a password manager and always asks in a terminal', async () => {
    const vault = await ask('pc_type_text', { text: 'x' }, fakePc({ handle: '42', app: 'Bitwarden', title: 'Vault' }));
    if (vault.card) await resumeApproval(vault.deps, vault.card.id, true, () => {});
    expect(vault.did).toEqual([]);

    const term = fakePc({ handle: '42', app: 'powershell', title: 'Windows PowerShell' });
    const deps = {
      db: openDb(':memory:'),
      chat: scripted(use('pc_type_text', { text: 'dir' })),
      pcAdapter: term.pc,
      auditLogPath: join(dir, 'a.log'),
      safetyConfig: { ...defaultSafetyConfig(), turboMode: true },
    };
    expect((await runChat(deps, { text: 'please list my files there' }, () => {})).status).toBe('paused');
  });

  it('is still there when the chat is opened again, with the answer once given', async () => {
    const { db, deps, res, card } = await ask('pc_type_text', { text: 'milk' });
    const lastCard = () =>
      threadView(db, res.threadId)
        .map((m) => (m.content.startsWith('{') ? JSON.parse(m.content).cards?.[0] : undefined))
        .find((c) => c?.type === 'approval');
    expect(lastCard()).toEqual(card);
    await resumeApproval(deps, card!.id, false, () => {});
    expect(lastCard()).toEqual({ ...card, decided: 'denied' });
  });
});

describe('the emergency stop', () => {
  it('stays on until someone presses Resume', async () => {
    const { post, get } = await serve(scripted());
    triggerKillSwitch();
    expect((await post('/pc/live/toggle', { active: true })).status).toBe(409);
    await post('/pc/cancel');
    expect(isKillSwitchActive()).toBe(true);
    expect(await get('/pc/live/config')).toMatchObject({ killSwitchActive: true });
    await post('/pc/reset');
    expect((await post('/pc/live/toggle', { active: true })).status).toBe(200);
    await post('/pc/live/toggle', { active: false });
  });
});

describe('text arrives whole', () => {
  const twoParts: ChatFn = async ({ onToken }) => {
    for (const t of ['First.', '\n\n', '- one\n', '- two']) onToken?.(t);
    return say('First.\n\n- one\n- two');
  };

  it('keeps line breaks while streaming', async () => {
    let text = '';
    await runChat({ db: openDb(':memory:'), chat: twoParts }, { text: 'list them for me' }, (e) => e.event === 'say' && (text += e.data.text));
    expect(text).toBe('First.\n\n- one\n- two');
  });

  it('sends the whole reply to Telegram', async () => {
    let sent = '';
    await handleTelegramUpdate(
      { update_id: 1, message: { chat: { id: 5 }, text: 'list them for me' } },
      {
        db: openDb(':memory:'),
        chat: twoParts,
        env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_ALLOWED_CHAT_ID: '5' },
        fetchFn: async (_u, init) => ((sent = JSON.parse(String(init?.body)).text), new Response('{}')),
      },
    );
    expect(sent).toBe('First.\n\n- one\n- two');
  });
});

describe('reminders', () => {
  it('ring at the same clock time after the clocks change', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Europe/Bucharest';
    try {
      const saturday = new Date(2027, 2, 27, 8, 0).getTime();
      expect(new Date(nextOccurrence(saturday, 'daily', saturday)).toString()).toContain('Mar 28 2027 08:00');
      expect(new Date(nextOccurrence(saturday, 'weekly', saturday)).toString()).toContain('Apr 03 2027 08:00');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('tell every open Mochi when they ring', async () => {
    const { db, get } = await serve(scripted());
    createReminder(db, { title: 'Tea', trigger_at: Date.now() - 1000 });
    const heard = await listener(db);
    expect(heard).toContainEqual({ kind: 'notify', title: 'Reminder', message: 'Tea' });
    expect(await get('/reminders')).toMatchObject([{ title: 'Tea', status: 'done' }]);
    expect(listReminders(db)).toHaveLength(1);
  });

  async function listener(db: ReturnType<typeof openDb>) {
    const { subscribeOverlay } = await import('../src/pc/overlayBus.ts');
    const got: unknown[] = [];
    const res = {
      writeHead() {},
      on() {},
      write: (s: string) => s.startsWith('data: ') && got.push(JSON.parse(s.slice(6))),
      writableEnded: false,
      destroyed: false,
    };
    subscribeOverlay(res as never);
    await processDueReminders({ db });
    res.destroyed = true;
    return got;
  }
});

describe('choices survive a restart', () => {
  it('writes safety choices to the settings file', async () => {
    const path = join(dir, 'settings.json');
    const { post } = await serve(scripted(), { settings: createSettings(path) });
    await post('/pc/safety', { trustedTools: ['type_text', 'nonsense'], turboMode: false });
    await post('/pc/live/config', { controlMode: 'guide' });
    await post('/pc/live/config', { controlMode: 'assist' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ trustedTools: ['type_text'], turboMode: false, controlMode: 'assist' });
    expect(createSettings(path).get().trustedTools).toEqual(['type_text']);
  });

  it('only switches to a model that is installed', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (url, init) =>
      String(url).includes('ollama.test')
        ? new Response(JSON.stringify({ models: [{ name: 'gemma4:12b', size: 8e9 }] }))
        : real(url, init)) as typeof fetch;
    cleanup.push(() => (globalThis.fetch = real));
    let picked = '';
    const { post, get } = await serve(scripted(), { ollamaUrl: 'http://ollama.test', setModel: (m) => (picked = m) });
    expect(await get('/models')).toMatchObject({ model: 'm', fixed: false, models: [{ name: 'gemma4:12b' }] });
    expect((await post('/model', { model: 'made-up:1b' })).status).toBe(404);
    expect((await post('/model', { model: 'gemma4:12b' })).status).toBe(200);
    expect(picked).toBe('gemma4:12b');
  });
});
