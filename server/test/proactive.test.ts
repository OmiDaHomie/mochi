import { describe, expect, it } from 'vitest';
import { threadView } from '../src/agent.ts';
import { isCalendarConfigured, listUpcomingEvents } from '../src/calendar.ts';
import { openDb } from '../src/db.ts';
import { sendNtfyNotification } from '../src/notifier.ts';
import type { ChatFn } from '../src/ollama.ts';
import { runConflictWatcher, runMorningBriefing } from '../src/proactive.ts';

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
  it('posts ntfy JSON payload with topic, title and message', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'msg1' }), { status: 200 });
    };

    const result = await sendNtfyNotification({
      serverUrl: 'https://ntfy.example.com',
      topic: 'mochi-alerts',
      title: 'Schedule Conflict',
      message: 'Standup overlaps with Design Sync',
      fetchFn: mockFetch,
    });

    expect(result).toEqual({ sent: true, status: 200 });
    expect(capturedUrl).toBe('https://ntfy.example.com');
    expect(capturedBody.topic).toBe('mochi-alerts');
    expect(capturedBody.title).toBe('Schedule Conflict');
    expect(capturedBody.message).toBe('Standup overlaps with Design Sync');
  });
});

describe('briefing and calendar notices', () => {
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

    const briefing = await runMorningBriefing({
      db,
      chat,
      fetchFn: mockFetch,
      now: () => new Date('2026-12-16T08:00:00Z'),
      ntfyUrl: 'https://ntfy.example.com',
      ntfyTopic: 'mochi-test',
      weatherLat: '45.75',
      weatherLon: '21.23',
      listEvents: async () => ({
        configured: true,
        events: [{ id: 'e1', summary: 'Standup', start: '2026-12-16T09:00:00Z', end: '2026-12-16T09:30:00Z' }],
      }),
    });

    // It is a chat of its own, so it can be opened and answered.
    const [saved] = threadView(db, briefing.threadId);
    expect(JSON.parse(saved.content)).toMatchObject({ say: expect.stringContaining('Good morning!'), cards: [{ type: 'summary' }] });
    expect(ntfyCalls).toHaveLength(1);
    expect(ntfyCalls[0].title).toBe('Morning briefing');
  });

  it('asks for no weather when no place is set', async () => {
    const urls: string[] = [];
    let prompt = '';
    await runMorningBriefing({
      db: openDb(':memory:'),
      chat: async ({ messages }) => ((prompt = messages.at(-1)!.content), { role: 'assistant', content: '{"say":"Hi","cards":[],"chips":[]}' }),
      fetchFn: async (url) => (urls.push(String(url)), new Response('{}')),
      listEvents: async () => ({ configured: false, events: [] }),
    });
    expect(urls).toEqual([]);
    expect(prompt).toContain('Do not mention the weather');
  });

  it('tells about a clash and an upcoming meeting once, however often it looks', async () => {
    const db = openDb(':memory:');
    const sent: Array<Record<string, unknown>> = [];
    const at = (t: string) => ({
      db,
      chat: (async () => ({ role: 'assistant', content: '{}' })) as ChatFn,
      fetchFn: (async (_u, init) => (sent.push(JSON.parse(String(init?.body))), new Response('{}'))) as typeof fetch,
      now: () => new Date(t),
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

    const first = await runConflictWatcher(at('2026-12-16T09:00:00Z'));
    expect(first.told.map((t) => t.kind).sort()).toEqual(['overlap', 'starting-soon']);
    expect((await runConflictWatcher(at('2026-12-16T09:15:00Z'))).told).toEqual([]);
    expect(sent).toHaveLength(2);

    // Only the clash needs an answer, and it is a chat that shows what will move and to when.
    const threads = db.prepare('SELECT id, title FROM threads').all() as Array<{ id: string; title: string }>;
    expect(threads.map((t) => t.title)).toEqual(['Overlap: Design Review & 1:1 Sync']);
    const question = JSON.parse(threadView(db, threads[0].id).at(-1)!.content);
    expect(question.cards[0]).toMatchObject({ type: 'approval', action: expect.stringContaining('Move "1:1 Sync" to') });
  });
});
