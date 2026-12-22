import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { isCalendarConfigured, listUpcomingEvents } from '../src/calendar.ts';
import { openDb } from '../src/db.ts';
import { buildProactiveActions, sendNtfyNotification } from '../src/notifier.ts';
import type { ChatFn } from '../src/ollama.ts';
import { runConflictWatcher, runMorningBriefing } from '../src/proactive.ts';
import { createApp } from '../src/server.ts';

const TOKEN = 'proactive-test-token';
const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

describe('calendar graceful degradation', () => {
  it('returns { configured: false, events: [] } when credentials/token are absent', async () => {
    const env = {
      GOOGLE_CREDENTIALS_PATH: '/nonexistent/credentials.json',
      GOOGLE_TOKEN_PATH: '/nonexistent/token.json',
    };
    expect(isCalendarConfigured(env)).toBe(false);
    const res = await listUpcomingEvents(24, fetch, env);
    expect(res).toEqual({ configured: false, events: [] });
  });
});

describe('ntfy notifier', () => {
  it('posts ntfy JSON payload with topic, title, message, and proactive actions', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'msg1' }), { status: 200 });
    };

    const actions = buildProactiveActions('https://mochi.tailnet.ts.net', 'act-1', 'thr-9');
    const result = await sendNtfyNotification({
      serverUrl: 'https://ntfy.example.com',
      topic: 'mochi-alerts',
      title: 'Schedule Conflict',
      message: 'Standup overlaps with Design Sync',
      actions,
      fetchFn: mockFetch,
    });

    expect(result).toEqual({ sent: true, status: 200 });
    expect(capturedUrl).toBe('https://ntfy.example.com');
    expect(capturedBody.topic).toBe('mochi-alerts');
    expect(capturedBody.title).toBe('Schedule Conflict');
    expect(capturedBody.message).toBe('Standup overlaps with Design Sync');
    expect(capturedBody.actions).toEqual([
      {
        action: 'http',
        label: 'Approve Reschedule',
        url: 'https://mochi.tailnet.ts.net/api/actions/act-1/execute',
        method: 'POST',
        clear: true,
      },
      {
        action: 'view',
        label: 'Open in Mochi',
        url: 'https://mochi.tailnet.ts.net/?thread=thr-9',
      },
    ]);
  });
});

describe('proactive briefing & conflict watcher', () => {
  it('generates morning briefing with mocked Open-Meteo weather and Ollama', async () => {
    const db = openDb(':memory:');
    const briefingReply = JSON.stringify({
      say: 'Good morning! Clear skies at 18C and 1 meeting today.',
      cards: [{ type: 'summary', title: 'Today', rows: [{ label: 'Weather', value: '18C' }] }],
      chips: ['Open calendar'],
    });
    const chat: ChatFn = async () => ({ role: 'assistant', content: briefingReply });

    const ntfyCalls: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('api.open-meteo.com')) {
        return new Response(
          JSON.stringify({
            current_weather: { temperature: 18, windspeed: 7, weathercode: 1 },
            daily: { temperature_2m_max: [21], temperature_2m_min: [12], precipitation_probability_max: [10] },
          }),
          { status: 200 },
        );
      }
      ntfyCalls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response('{}', { status: 200 });
    };

    const item = await runMorningBriefing({
      db,
      chat,
      fetchFn: mockFetch,
      now: () => new Date('2026-12-16T08:00:00Z'),
      ntfyUrl: 'https://ntfy.example.com',
      ntfyTopic: 'mochi-test',
      listEvents: async () => ({
        configured: true,
        events: [{ id: 'e1', summary: 'Standup', start: '2026-12-16T09:00:00Z', end: '2026-12-16T09:30:00Z' }],
      }),
    });

    expect(item.kind).toBe('briefing');
    expect(item.say).toContain('Good morning!');
    expect(item.cards).toHaveLength(1);
    expect(ntfyCalls).toHaveLength(1);
    expect(ntfyCalls[0].title).toBe('Morning Briefing');
  });

  it('detects overlapping meetings and events starting within 60m', async () => {
    const db = openDb(':memory:');
    const chat: ChatFn = async () => ({ role: 'assistant', content: '{}' });
    const ntfyCalls: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      ntfyCalls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response('{}', { status: 200 });
    };

    const now = new Date('2026-12-16T09:00:00Z');
    const scan = await runConflictWatcher({
      db,
      chat,
      fetchFn: mockFetch,
      now: () => now,
      publicBaseUrl: 'https://mochi.local',
      ntfyUrl: 'https://ntfy.example.com',
      ntfyTopic: 'mochi-test',
      listEvents: async () => ({
        configured: true,
        events: [
          { id: 'e1', summary: 'Design Review', start: '2026-12-16T10:00:00Z', end: '2026-12-16T11:00:00Z' },
          { id: 'e2', summary: '1:1 Sync', start: '2026-12-16T10:30:00Z', end: '2026-12-16T11:15:00Z' },
          { id: 'e3', summary: 'Quick Standup', start: '2026-12-16T09:20:00Z', end: '2026-12-16T09:35:00Z' },
        ],
      }),
    });

    expect(scan.configured).toBe(true);
    expect(scan.detected).toBe(2);
    expect(scan.items.map((i) => i.title)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Overlap: Design Review & 1:1 Sync'),
        expect.stringContaining('Starting in 20m: Quick Standup'),
      ]),
    );
    const approvals = db.prepare("SELECT * FROM approvals WHERE status = 'pending'").all();
    expect(approvals).toHaveLength(2);
    expect(ntfyCalls).toHaveLength(2);
    expect(Array.isArray(ntfyCalls[0].actions)).toBe(true);
  });
});

describe('proactive HTTP routes', () => {
  const db = openDb(':memory:');
  const chat: ChatFn = async () => ({
    role: 'assistant',
    content: JSON.stringify({ say: 'Briefing ready.', cards: [], chips: [] }),
  });
  const app = createApp(
    {
      db,
      chat,
      fetchFn: async () =>
        new Response(JSON.stringify({ current_weather: { temperature: 20 } }), { status: 200 }),
      listEvents: async () => ({
        configured: true,
        events: [
          { id: 'a1', summary: 'Morning Sync', start: '2026-12-16T09:00:00Z', end: '2026-12-16T10:00:00Z' },
          { id: 'a2', summary: 'Lunch Prep', start: '2026-12-16T09:45:00Z', end: '2026-12-16T10:15:00Z' },
        ],
      }),
    },
    { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'm' },
  );
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });
  afterAll(() => void app.close());

  it('exposes /health flags, /proactive/feed, /proactive/briefing, /proactive/scan, execute, and dismiss', async () => {
    const health = await (await fetch(`${base}/health`, { headers: auth })).json();
    expect(typeof health.calendarConfigured).toBe('boolean');
    expect(typeof health.ntfyConfigured).toBe('boolean');

    const briefingRes = await fetch(`${base}/proactive/briefing`, { method: 'POST', headers: auth });
    expect(briefingRes.status).toBe(200);
    const briefing = await briefingRes.json();
    expect(briefing.kind).toBe('briefing');

    const scanRes = await fetch(`${base}/proactive/scan`, { method: 'POST', headers: auth });
    expect(scanRes.status).toBe(200);
    const scan = await scanRes.json();
    expect(scan.detected).toBe(1);
    const actionId = scan.items[0].action_id as string;
    expect(actionId).toBeTruthy();

    const feedBefore = (await (await fetch(`${base}/proactive/feed`, { headers: auth })).json()) as Array<{
      id: string;
      status: string;
    }>;
    expect(feedBefore).toHaveLength(2);

    const execRes = await fetch(`${base}/api/actions/${actionId}/execute`, { method: 'POST', headers: auth });
    expect(execRes.status).toBe(200);
    const execBody = await execRes.json();
    expect(execBody.status).toBe('executed');

    const feedAfter = (await (await fetch(`${base}/proactive/feed`, { headers: auth })).json()) as Array<{
      action_id: string | null;
      status: string;
    }>;
    expect(feedAfter.find((f) => f.action_id === actionId)?.status).toBe('executed');

    const dismissRes = await fetch(`${base}/api/actions/${briefing.id}/dismiss`, { method: 'POST', headers: auth });
    expect(dismissRes.status).toBe(200);
    expect((await dismissRes.json()).status).toBe('dismissed');
  });
});
