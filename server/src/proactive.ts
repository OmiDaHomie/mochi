import { parseMuseReply } from '../../src/lib/cardProtocol.ts';
import { askApproval, type AgentDeps } from './agent.ts';
import { listUpcomingEvents, type CalendarEvent } from './calendar.ts';
import { addMessage, ensureThread, type Db } from './db.ts';
import { notifyPerson } from './notifier.ts';
import { processDueReminders } from './reminders.ts';

export interface ProactiveDeps extends AgentDeps {
  fetchFn?: typeof fetch;
  now?: () => Date;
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

/** Remembers that someone was told, so they are told once. False when they already were. */
function announceOnce(db: Db, kind: 'briefing' | 'nudge', key: string, say: string, nowMs: number): boolean {
  if (db.prepare('SELECT 1 FROM proactive_feed WHERE title = ? LIMIT 1').get(key)) return false;
  db.prepare(
    "INSERT INTO proactive_feed (id, kind, title, say, cards_json, action_id, status, created_at) VALUES (?, ?, ?, ?, '[]', NULL, 'active', ?)",
  ).run(crypto.randomUUID(), kind, key, say, nowMs);
  return true;
}

const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Writes the briefing into a new chat and says it is there. */
export async function runMorningBriefing(deps: ProactiveDeps): Promise<{ threadId: string; say: string }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const lat = deps.weatherLat ?? process.env.WEATHER_LAT;
  const lon = deps.weatherLon ?? process.env.WEATHER_LON;

  const [cal, weather] = await Promise.all([
    deps.listEvents ? deps.listEvents(24) : listUpcomingEvents(24, fetchFn),
    lat && lon ? fetchWeather(lat, lon, fetchFn) : null,
  ]);

  const prompt = [
    `Date/Time: ${now.toString()}`,
    cal.configured ? `Events next 24h: ${JSON.stringify(cal.events)}` : 'No calendar is connected. Do not mention events.',
    weather?.available ? `Weather: ${JSON.stringify(weather)}` : 'No weather data. Do not mention the weather.',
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

  const reply = parseMuseReply(msg.content);
  announceOnce(deps.db, 'briefing', `Morning briefing ${localDay(now)}`, reply.say, now.getTime());
  const threadId = ensureThread(deps.db, undefined, `Morning briefing, ${now.toLocaleDateString([], { day: 'numeric', month: 'long' })}`);
  addMessage(deps.db, threadId, { role: 'assistant', content: JSON.stringify(reply) });
  await notifyPerson({ serverUrl: deps.ntfyUrl, topic: deps.ntfyTopic, title: 'Morning briefing', message: reply.say, fetchFn });
  return { threadId, say: reply.say };
}

export interface ConflictDetection {
  kind: 'overlap' | 'back-to-back' | 'starting-soon';
  title: string;
  say: string;
  /** The same meeting gives the same key on every scan. */
  key: string;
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
        key: `overlap|${cur.id}|${cur.end}|${next.id}|${next.start}`,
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
        key: `back-to-back|${cur.id}|${cur.end}|${next.id}|${next.start}`,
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
        key: `soon|${ev.id}|${ev.start}`,
        title: `${ev.summary} at ${clock(startMs)}`,
        say: `"${ev.summary}" starts in ${mins} minute${mins === 1 ? '' : 's'}.`,
        event: ev,
      });
    }
  }

  return findings;
}

/** Tells the person about each upcoming meeting and each clash once. A clash also becomes a chat with a question in it. */
export async function runConflictWatcher(deps: ProactiveDeps): Promise<{ configured: boolean; told: ConflictDetection[] }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const cal = deps.listEvents ? await deps.listEvents(24) : await listUpcomingEvents(24, fetchFn);
  if (!cal.configured) return { configured: false, told: [] };

  const told: ConflictDetection[] = [];
  for (const f of detectCalendarConflicts(cal.events, now.getTime())) {
    if (!announceOnce(deps.db, 'nudge', f.key, f.say, now.getTime())) continue;
    told.push(f);
    if (f.suggestedStartIso && f.suggestedEndIso) {
      const threadId = ensureThread(deps.db, undefined, f.title);
      addMessage(deps.db, threadId, { role: 'assistant', content: f.say });
      const start = Date.parse(f.suggestedStartIso);
      askApproval(deps.db, {
        threadId,
        tool: 'reschedule_event',
        args: { eventId: f.event.id, newStartIso: f.suggestedStartIso, newEndIso: f.suggestedEndIso },
        action: `Move "${f.event.summary}" to ${clock(start)}`,
        detail: `${new Date(start).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}, ${clock(start)} to ${clock(Date.parse(f.suggestedEndIso))}, in Google Calendar.`,
      });
    }
    await notifyPerson({ serverUrl: deps.ntfyUrl, topic: deps.ntfyTopic, title: f.title, message: f.say, fetchFn });
  }
  return { configured: true, told };
}

export function hasTodaysBriefing(db: Db, now: Date): boolean {
  return Boolean(db.prepare('SELECT 1 FROM proactive_feed WHERE title = ? LIMIT 1').get(`Morning briefing ${localDay(now)}`));
}

export function startProactiveScheduler(deps: ProactiveDeps): () => void {
  // Off unless asked for: it runs the model, which would load it into graphics memory while someone is gaming.
  const briefing = process.env.MORNING_BRIEFING === '1';
  let lastBriefingDate = '';
  let lastScanAt = 0;
  const FIFTEEN_MIN_MS = 15 * 60_000;

  const tick = async () => {
    const now = (deps.now ?? (() => new Date()))();
    const today = localDay(now);
    if (briefing && now.getHours() >= 8 && lastBriefingDate !== today && !hasTodaysBriefing(deps.db, now)) {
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
