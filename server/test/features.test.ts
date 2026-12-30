import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractAndSaveMemories, runChat, type AgentEvent } from '../src/agent.ts';
import { getMemory, openDb, type StoredMessage } from '../src/db.ts';
import type { ChatFn } from '../src/ollama.ts';
import { searchWeb } from '../src/pc/browser.ts';
import { createReminder, processDueReminders } from '../src/reminders.ts';
import { createApp, SPEAK_TIMEOUT_MS } from '../src/server.ts';

const TOKEN = 'features-test-token';
const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

const logDir = mkdtempSync(join(tmpdir(), 'mochi-feat-'));
const auditLogPath = join(logDir, 'actions.log');
writeFileSync(
  auditLogPath,
  `${JSON.stringify({ timestamp: '2026-12-17T09:00:00Z', tool: 'clock', path: 'router', approval: 'auto', durationMs: 2, result: '10:00' })}\n`,
  'utf8',
);

const db = openDb(':memory:');
let chatHandler: ChatFn = async () => ({ role: 'assistant', content: 'Done.' });
const app = createApp(
  { db, chat: (req) => chatHandler(req), auditLogPath },
  { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'qwen3:8b' },
);
let base = '';

beforeAll(async () => {
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => {
  app.close();
  rmSync(logDir, { recursive: true, force: true });
});

describe('flattened emit_card & auto memory extraction', () => {
  it('normalizes flat emit_card args and extracts user memories automatically', async () => {
    const script: StoredMessage[] = [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            function: {
              name: 'emit_card',
              arguments: {
                card_type: 'checklist',
                title: 'Morning',
                items: ['Drink water', 'Stretch'],
                chips: ['Save to Tasks'],
              },
            },
          },
        ],
      },
      { role: 'assistant', content: 'Here is your morning checklist.' },
    ];
    chatHandler = async () => script.shift() ?? { role: 'assistant', content: 'Ok.' };

    const events: AgentEvent[] = [];
    const res = await runChat(
      { db, chat: chatHandler },
      { text: 'I live in Lisbon. Give me a morning checklist.' },
      (e) => events.push(e),
    );
    expect(res.status).toBe('complete');
    if (res.status === 'complete') {
      expect(res.reply.cards).toEqual([
        {
          type: 'checklist',
          title: 'Morning',
          items: [
            { text: 'Drink water', done: false },
            { text: 'Stretch', done: false },
          ],
        },
      ]);
      expect(res.reply.chips).toEqual(['Save to Tasks']);
    }
    expect(events.some((e) => e.event === 'card')).toBe(true);

    const memRows = db.prepare('SELECT key, value FROM memory').all() as Array<{ key: string; value: string }>;
    const memMap = Object.fromEntries(memRows.map((r) => [r.key, r.value]));
    expect(memMap.location).toContain('Lisbon');
    expect(extractAndSaveMemories(db, 'My favorite tea is matcha.')).toContain('favorite_tea');
  });

  it('keeps only the place or favorite, not the rest of the sentence', () => {
    const learned = (text: string) => {
      const fresh = openDb(':memory:');
      extractAndSaveMemories(fresh, text);
      return getMemory(fresh);
    };
    expect(learned('I live in Bucharest and I need a taxi for tomorrow morning')).toEqual(['location: Bucharest']);
    expect(learned('I live in constant fear of exams')).toEqual([]);
    expect(learned('I live in București, but I study in Cluj')).toEqual(['location: București']);
    expect(learned('I live in Cluj-Napoca, Romania.')).toEqual(['location: Cluj-Napoca, Romania']);
    expect(learned('I live in Trinidad and Tobago')).toEqual(['location: Trinidad and Tobago']);
    expect(learned('I live in the Netherlands now')).toEqual(['location: the Netherlands']);
    expect(learned('I live in St. Louis')).toEqual(['location: St. Louis']);
    expect(learned('I live in Paris.')).toEqual(['location: Paris']);
    expect(learned('I live in London, Maria lives in Rome')).toEqual(['location: London']);
    expect(learned('My favorite color is blue and I want to paint the wall')).toEqual(['favorite_color: blue']);
    expect(learned('My favorite band is Florence and the Machine')).toEqual(['favorite_band: Florence and the Machine']);
  });

  it('gives a long spoken reply time to finish', () => {
    // The longest text is 1000 characters, and a slow voice says about 10 a second.
    expect(SPEAK_TIMEOUT_MS).toBeGreaterThan(100_000);
  });
});

describe('searchWeb & untrusted web escalation', () => {
  it('parses top DuckDuckGo HTML results and escalates PC tools after search_web', async () => {
    const ddgHtml = `
      <a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.com%2Fa">First Result</a>
      <a class="result__snippet">Snippet one</a>
      <a class="result__a" href="https://example.org/b">Second Result</a>
      <a class="result__snippet">Snippet two</a>
    `;
    const fakeFetch = vi.fn(async () => new Response(ddgHtml, { status: 200 })) as unknown as typeof fetch;
    const searchRes = await searchWeb('local ai', fakeFetch);
    expect(searchRes.ok).toBe(true);
    expect(searchRes.results).toEqual([
      { title: 'First Result', url: 'https://example.com/a', snippet: 'Snippet one' },
      { title: 'Second Result', url: 'https://example.org/b', snippet: 'Snippet two' },
    ]);

    const origFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    try {
      const script: StoredMessage[] = [
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'search_web', arguments: { query: 'notepad' } } }] },
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'pc_open_app', arguments: { name: 'notepad' } } }] },
      ];
      const paused = await runChat(
        { db, chat: async () => script.shift() ?? { role: 'assistant', content: 'Done' } },
        { text: 'Search notepad and open it' },
        () => {},
      );
      expect(paused.status).toBe('paused');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('reminder routes', () => {
  it('manages reminders CRUD and processes due reminders', async () => {
    const postRes = await fetch(`${base}/reminders`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Take vitamins', trigger_at: Date.now() - 1000, repeat: 'daily' }),
    });
    expect(postRes.status).toBe(201);
    const created = await postRes.json();
    expect(created.repeat).toBe('daily');

    createReminder(db, { title: 'One-off ping', trigger_at: Date.now() - 500, repeat: 'none' });
    const processed = await processDueReminders({ db, now: () => new Date() });
    expect(processed.triggered).toBeGreaterThanOrEqual(2);

    const list = (await (await fetch(`${base}/reminders`, { headers: auth })).json()) as Array<Record<string, unknown>>;
    const daily = list.find((r) => r.id === created.id)!;
    expect(daily.status).toBe('pending');
    expect(Number(daily.trigger_at)).toBeGreaterThan(Date.now());

    const del = await fetch(`${base}/reminders/${created.id}`, { method: 'DELETE', headers: auth });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/reminders/${created.id}`, { method: 'DELETE', headers: auth })).status).toBe(404);
  });
});
