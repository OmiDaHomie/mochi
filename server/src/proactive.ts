import type { Card } from '../../src/lib/cardProtocol.ts';
import { parseMuseReply } from '../../src/lib/cardProtocol.ts';
import type { AgentDeps } from './agent.ts';
import { listUpcomingEvents, type CalendarEvent } from './calendar.ts';
import { ensureThread, type Db } from './db.ts';
import { buildProactiveActions, sendNtfyNotification } from './notifier.ts';
import { processDueReminders } from './reminders.ts';

export interface ProactiveFeedItem {
  id: string;
  kind: 'briefing' | 'nudge';
  title: string;
  say: string;
  cards: Card[];
  action_id: string | null;
  status: 'active' | 'executed' | 'dismissed';
  created_at: number;
}

export interface ProactiveDeps extends AgentDeps {
  fetchFn?: typeof fetch;
  now?: () => Date;
  publicBaseUrl?: string;
  ntfyUrl?: string;
  ntfyTopic?: string;
  weatherLat?: string;
  weatherLon?: string;
  listEvents?: (hoursAhead: number) => Promise<{ configured: boolean; events: CalendarEvent[]; error?: string }>;
}

interface WeatherSummary {
  available: boolean;
  temperatureC?: number;
  windSpeedKmh?: number;
  weatherCode?: number;
  highC?: number;
  lowC?: number;
  precipChancePct?: number;
}

async function fetchWeather(
  lat: string,
  lon: string,
  fetchFn: typeof fetch = fetch,
): Promise<WeatherSummary> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}` +
    `&longitude=${encodeURIComponent(lon)}` +
    `&current_weather=true&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto`;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { available: false };
    const data = (await res.json()) as {
      current_weather?: { temperature?: number; windspeed?: number; weathercode?: number };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };
    return {
      available: true,
      temperatureC: data.current_weather?.temperature,
      windSpeedKmh: data.current_weather?.windspeed,
      weatherCode: data.current_weather?.weathercode,
      highC: data.daily?.temperature_2m_max?.[0],
      lowC: data.daily?.temperature_2m_min?.[0],
      precipChancePct: data.daily?.precipitation_probability_max?.[0],
    };
  } catch {
    return { available: false };
  }
}

function insertFeedItem(
  db: Db,
  item: Omit<ProactiveFeedItem, 'cards'> & { cards: Card[] },
): ProactiveFeedItem {
  db.prepare(
    'INSERT INTO proactive_feed (id, kind, title, say, cards_json, action_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    item.id,
    item.kind,
    item.title,
    item.say,
    JSON.stringify(item.cards),
    item.action_id,
    item.status,
    item.created_at,
  );
  return item;
}

export function listProactiveFeed(db: Db, limit = 50): ProactiveFeedItem[] {
  const rows = db
    .prepare('SELECT id, kind, title, say, cards_json, action_id, status, created_at FROM proactive_feed ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<{
    id: string;
    kind: 'briefing' | 'nudge';
    title: string;
    say: string;
    cards_json: string;
    action_id: string | null;
    status: 'active' | 'executed' | 'dismissed';
    created_at: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    say: r.say,
    cards: JSON.parse(r.cards_json) as Card[],
    action_id: r.action_id,
    status: r.status,
    created_at: r.created_at,
  }));
}

export async function runMorningBriefing(deps: ProactiveDeps): Promise<ProactiveFeedItem> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const lat = deps.weatherLat ?? process.env.WEATHER_LAT ?? '35.6762';
  const lon = deps.weatherLon ?? process.env.WEATHER_LON ?? '139.6503';

  const [cal, weather] = await Promise.all([
    deps.listEvents ? deps.listEvents(24) : listUpcomingEvents(24, fetchFn),
    fetchWeather(lat, lon, fetchFn),
  ]);

  const prompt = [
    `Date/Time: ${now.toISOString()}`,
    `Calendar configured: ${cal.configured}. Events next 24h: ${JSON.stringify(cal.events)}`,
    `Weather (${lat}, ${lon}): ${JSON.stringify(weather)}`,
    'Write a short, warm morning briefing for the user. Return ONLY valid JSON matching {"say": string, "cards": [...], "chips": [...]} with a helpful summary or timeline card.',
  ].join('\n');

  const msg = await deps.chat({
    messages: [
      {
        role: 'system',
        content:
          'You are Mochi, a warm personal assistant. Respond ONLY with JSON: {"say": string, "cards": [...], "chips": [...]}.',
      },
      { role: 'user', content: prompt },
    ],
    tools: false,
  });

  const parsed = parseMuseReply(msg.content);
  const id = crypto.randomUUID();
  const title = `Morning Briefing (${now.toISOString().slice(0, 10)})`;
  const item = insertFeedItem(deps.db, {
    id,
    kind: 'briefing',
    title,
    say: parsed.say,
    cards: parsed.cards,
    action_id: null,
    status: 'active',
    created_at: now.getTime(),
  });

  await sendNtfyNotification({
    serverUrl: deps.ntfyUrl,
    topic: deps.ntfyTopic,
    title: 'Morning Briefing',
    message: parsed.say,
    fetchFn,
  });

  return item;
}

export interface ConflictDetection {
  kind: 'overlap' | 'back-to-back' | 'starting-soon';
  title: string;
  say: string;
  event: CalendarEvent;
  relatedEvent?: CalendarEvent;
  suggestedStartIso?: string;
  suggestedEndIso?: string;
}

export function detectCalendarConflicts(events: CalendarEvent[], nowMs: number): ConflictDetection[] {
  const sorted = [...events]
    .filter((e) => Number.isFinite(Date.parse(e.start)) && Number.isFinite(Date.parse(e.end)))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  const findings: ConflictDetection[] = [];
  const coveredIds = new Set<string>();

  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const curEnd = Date.parse(cur.end);
    const nextStart = Date.parse(next.start);
    const nextEnd = Date.parse(next.end);
    const nextDuration = Math.max(15 * 60_000, nextEnd - nextStart);
    const bufferMs = 15 * 60_000;
    const suggestedStartIso = new Date(curEnd + bufferMs).toISOString();
    const suggestedEndIso = new Date(curEnd + bufferMs + nextDuration).toISOString();

    if (nextStart < curEnd) {
      coveredIds.add(cur.id);
      coveredIds.add(next.id);
      findings.push({
        kind: 'overlap',
        title: `Overlap: ${cur.summary} & ${next.summary}`,
        say: `"${cur.summary}" overlaps with "${next.summary}". Want me to move "${next.summary}" 15 minutes after "${cur.summary}" ends?`,
        event: next,
        relatedEvent: cur,
        suggestedStartIso,
        suggestedEndIso,
      });
    } else if (nextStart === curEnd) {
      coveredIds.add(cur.id);
      coveredIds.add(next.id);
      findings.push({
        kind: 'back-to-back',
        title: `Back-to-back: ${cur.summary} -> ${next.summary}`,
        say: `"${cur.summary}" and "${next.summary}" have zero buffer between them. Want me to add a 15-minute break?`,
        event: next,
        relatedEvent: cur,
        suggestedStartIso,
        suggestedEndIso,
      });
    }
  }

  for (const ev of sorted) {
    const startMs = Date.parse(ev.start);
    const diffMs = startMs - nowMs;
    if (diffMs >= 0 && diffMs <= 60 * 60_000 && !coveredIds.has(ev.id)) {
      const mins = Math.max(1, Math.round(diffMs / 60_000));
      findings.push({
        kind: 'starting-soon',
        title: `Starting in ${mins}m: ${ev.summary}`,
        say: `"${ev.summary}" starts in ${mins} minute${mins === 1 ? '' : 's'}.`,
        event: ev,
      });
    }
  }

  return findings;
}

export async function runConflictWatcher(
  deps: ProactiveDeps,
): Promise<{ configured: boolean; detected: number; items: ProactiveFeedItem[] }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const cal = deps.listEvents ? await deps.listEvents(24) : await listUpcomingEvents(24, fetchFn);
  if (!cal.configured) {
    return { configured: false, detected: 0, items: [] };
  }

  const findings = detectCalendarConflicts(cal.events, now.getTime());
  const publicBaseUrl = (deps.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
  const created: ProactiveFeedItem[] = [];

  for (const f of findings) {
    const existing = deps.db
      .prepare("SELECT id FROM proactive_feed WHERE status = 'active' AND title = ?")
      .get(f.title) as { id: string } | undefined;
    if (existing) continue;

    const threadId = ensureThread(deps.db, undefined, f.title);
    const approvalId = crypto.randomUUID();
    const isReschedule = Boolean(f.suggestedStartIso && f.suggestedEndIso);
    const toolName = isReschedule ? 'reschedule_event' : 'request_approval';
    const toolArgs = isReschedule
      ? {
          eventId: f.event.id,
          newStartIso: f.suggestedStartIso,
          newEndIso: f.suggestedEndIso,
          action: 'Approve Reschedule',
          detail: f.say,
        }
      : {
          action: 'Acknowledge Reminder',
          detail: f.say,
        };

    deps.db
      .prepare('INSERT INTO approvals (id, thread_id, tool, args, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(approvalId, threadId, toolName, JSON.stringify(toolArgs), now.getTime());

    const cards: Card[] = [
      {
        type: 'approval',
        id: approvalId,
        action: isReschedule ? 'Approve Reschedule' : 'Upcoming Event',
        detail: f.say,
      },
    ];

    const feedItem = insertFeedItem(deps.db, {
      id: crypto.randomUUID(),
      kind: 'nudge',
      title: f.title,
      say: f.say,
      cards,
      action_id: approvalId,
      status: 'active',
      created_at: now.getTime(),
    });
    created.push(feedItem);

    await sendNtfyNotification({
      serverUrl: deps.ntfyUrl,
      topic: deps.ntfyTopic,
      title: f.title,
      message: f.say,
      actions: buildProactiveActions(publicBaseUrl, approvalId, threadId),
      fetchFn,
    });
  }

  return { configured: true, detected: created.length, items: created };
}

export function hasTodaysBriefing(db: Db, isoDate: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM proactive_feed WHERE kind = 'briefing' AND title LIKE ? LIMIT 1")
    .get(`%${isoDate}%`);
  return Boolean(row);
}

export async function catchUpMissedBriefing(deps: ProactiveDeps): Promise<ProactiveFeedItem | null> {
  const now = (deps.now ?? (() => new Date()))();
  if (now.getHours() < 8) return null;
  const today = now.toISOString().slice(0, 10);
  if (hasTodaysBriefing(deps.db, today)) return null;
  return runMorningBriefing(deps);
}

export function startProactiveScheduler(deps: ProactiveDeps): () => void {
  let lastBriefingDate = '';
  let lastScanAt = 0;
  const FIFTEEN_MIN_MS = 15 * 60_000;

  const tick = async () => {
    const now = (deps.now ?? (() => new Date()))();
    const today = now.toISOString().slice(0, 10);
    if (now.getHours() >= 8 && lastBriefingDate !== today && !hasTodaysBriefing(deps.db, today)) {
      lastBriefingDate = today;
      try {
        await runMorningBriefing(deps);
      } catch (e) {
        console.error('Morning briefing failed:', (e as Error).message);
      }
    }
    if (now.getTime() - lastScanAt >= FIFTEEN_MIN_MS) {
      lastScanAt = now.getTime();
      try {
        await runConflictWatcher(deps);
      } catch (e) {
        console.error('Conflict watcher failed:', (e as Error).message);
      }
    }
    try {
      await processDueReminders(deps);
    } catch (e) {
      console.error('Reminder tick failed:', (e as Error).message);
    }
  };

  // Catch up on a missed 08:00 briefing shortly after server start
  const bootTimer = setTimeout(() => {
    void tick();
  }, 3000);
  bootTimer.unref();

  const timer = setInterval(() => {
    void tick();
  }, 60_000);
  timer.unref();
  return () => {
    clearTimeout(bootTimer);
    clearInterval(timer);
  };
}
