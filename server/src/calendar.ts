import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

export interface CalendarEvent {
  id: string;
  summary: string;
  description?: string;
  start: string;
  end: string;
  htmlLink?: string;
}

export interface FreeSlot {
  start: string;
  end: string;
  durationMinutes: number;
}

interface CredentialsFile {
  client_id?: string;
  client_secret?: string;
  token_uri?: string;
  installed?: { client_id?: string; client_secret?: string; token_uri?: string };
  web?: { client_id?: string; client_secret?: string; token_uri?: string };
}

interface TokenFile {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
  token_type?: string;
}

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function getPaths(env: NodeJS.ProcessEnv = process.env) {
  return {
    credentialsPath: env.GOOGLE_CREDENTIALS_PATH || './credentials.json',
    tokenPath: env.GOOGLE_TOKEN_PATH || './token.json',
  };
}

export function isCalendarConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const { credentialsPath, tokenPath } = getPaths(env);
  return existsSync(credentialsPath) && existsSync(tokenPath);
}

function readOAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const { credentialsPath, tokenPath } = getPaths(env);
  const rawCreds = JSON.parse(readFileSync(credentialsPath, 'utf8')) as CredentialsFile;
  const creds = rawCreds.installed ?? rawCreds.web ?? rawCreds;
  const token = JSON.parse(readFileSync(tokenPath, 'utf8')) as TokenFile;
  return {
    credentialsPath,
    tokenPath,
    clientId: creds.client_id ?? '',
    clientSecret: creds.client_secret ?? '',
    tokenUri: creds.token_uri || DEFAULT_TOKEN_URI,
    token,
  };
}

async function getAccessToken(fetchFn: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const cfg = readOAuthConfig(env);
  const now = Date.now();
  const isExpired = !cfg.token.access_token || (typeof cfg.token.expiry_date === 'number' && cfg.token.expiry_date <= now + 60_000);
  if (!isExpired && cfg.token.access_token) {
    return cfg.token.access_token;
  }
  if (!cfg.token.refresh_token || !cfg.clientId || !cfg.clientSecret) {
    if (cfg.token.access_token) return cfg.token.access_token;
    throw new Error('Google Calendar token expired and cannot be refreshed (missing refresh_token or client credentials).');
  }

  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: cfg.token.refresh_token,
    grant_type: 'refresh_token',
  });
  const res = await fetchFn(cfg.tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`OAuth token refresh failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const refreshed = (await res.json()) as { access_token: string; expires_in?: number; token_type?: string };
  const updated: TokenFile = {
    ...cfg.token,
    access_token: refreshed.access_token,
    expiry_date: now + (refreshed.expires_in ?? 3600) * 1000,
    ...(refreshed.token_type ? { token_type: refreshed.token_type } : {}),
  };
  try {
    writeFileSync(cfg.tokenPath, JSON.stringify(updated, null, 2), 'utf8');
  } catch {
    // Ignore write failure on read-only mounts; in-memory token still works for this call.
  }
  return refreshed.access_token;
}

interface GoogleEventItem {
  id?: string;
  summary?: string;
  description?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

function normalizeEvent(item: GoogleEventItem): CalendarEvent | null {
  const start = item.start?.dateTime ?? item.start?.date;
  const end = item.end?.dateTime ?? item.end?.date;
  if (!item.id || !start || !end) return null;
  return {
    id: item.id,
    summary: item.summary || '(No title)',
    ...(item.description ? { description: item.description } : {}),
    start,
    end,
    ...(item.htmlLink ? { htmlLink: item.htmlLink } : {}),
  };
}

export async function listUpcomingEvents(
  hoursAhead = 24,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; events: CalendarEvent[]; error?: string }> {
  if (!isCalendarConfigured(env)) {
    return { configured: false, events: [] };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const now = new Date();
    const max = new Date(now.getTime() + Math.max(1, hoursAhead) * 3600_000);
    const params = new URLSearchParams({
      timeMin: now.toISOString(),
      timeMax: max.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
    });
    const res = await fetchFn(`${CALENDAR_API}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return { configured: true, events: [], error: `Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const data = (await res.json()) as { items?: GoogleEventItem[] };
    const events = (data.items ?? []).map(normalizeEvent).filter((e): e is CalendarEvent => e !== null);
    return { configured: true, events };
  } catch (e) {
    return { configured: true, events: [], error: (e as Error).message };
  }
}

export async function findFreeSlots(
  dateStr: string,
  durationMinutes = 30,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; slots: FreeSlot[]; error?: string }> {
  if (!isCalendarConfigured(env)) {
    return { configured: false, slots: [] };
  }
  const dayStart = new Date(`${dateStr}T08:00:00`);
  const dayEnd = new Date(`${dateStr}T20:00:00`);
  if (Number.isNaN(dayStart.getTime()) || Number.isNaN(dayEnd.getTime())) {
    return { configured: true, slots: [], error: `Invalid date: ${dateStr}` };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const params = new URLSearchParams({
      timeMin: dayStart.toISOString(),
      timeMax: dayEnd.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
    });
    const res = await fetchFn(`${CALENDAR_API}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return { configured: true, slots: [], error: `Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const data = (await res.json()) as { items?: GoogleEventItem[] };
    const busy = (data.items ?? [])
      .map(normalizeEvent)
      .filter((e): e is CalendarEvent => e !== null)
      .map((e) => ({ start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }))
      .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end))
      .sort((a, b) => a.start - b.start);

    const minMs = Math.max(5, durationMinutes) * 60_000;
    const slots: FreeSlot[] = [];
    let cursor = dayStart.getTime();
    const endLimit = dayEnd.getTime();

    for (const block of busy) {
      if (block.start > cursor && block.start - cursor >= minMs) {
        const slotEnd = Math.min(block.start, endLimit);
        if (slotEnd - cursor >= minMs) {
          slots.push({
            start: new Date(cursor).toISOString(),
            end: new Date(slotEnd).toISOString(),
            durationMinutes: Math.floor((slotEnd - cursor) / 60_000),
          });
        }
      }
      cursor = Math.max(cursor, block.end);
      if (cursor >= endLimit) break;
    }
    if (endLimit - cursor >= minMs) {
      slots.push({
        start: new Date(cursor).toISOString(),
        end: new Date(endLimit).toISOString(),
        durationMinutes: Math.floor((endLimit - cursor) / 60_000),
      });
    }
    return { configured: true, slots };
  } catch (e) {
    return { configured: true, slots: [], error: (e as Error).message };
  }
}

export async function rescheduleEvent(
  eventId: string,
  newStartIso: string,
  newEndIso: string,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; ok: boolean; event?: CalendarEvent; error?: string }> {
  if (!isCalendarConfigured(env)) {
    return { configured: false, ok: false, error: 'Google Calendar is not configured.' };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const res = await fetchFn(`${CALENDAR_API}/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: { dateTime: newStartIso }, end: { dateTime: newEndIso } }),
    });
    if (!res.ok) {
      return { configured: true, ok: false, error: `Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const item = (await res.json()) as GoogleEventItem;
    return { configured: true, ok: true, event: normalizeEvent(item) ?? undefined };
  } catch (e) {
    return { configured: true, ok: false, error: (e as Error).message };
  }
}

export async function createEvent(
  summary: string,
  startIso: string,
  endIso: string,
  description?: string,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; ok: boolean; event?: CalendarEvent; error?: string }> {
  if (!isCalendarConfigured(env)) {
    return { configured: false, ok: false, error: 'Google Calendar is not configured.' };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const res = await fetchFn(CALENDAR_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary,
        start: { dateTime: startIso },
        end: { dateTime: endIso },
        ...(description ? { description } : {}),
      }),
    });
    if (!res.ok) {
      return { configured: true, ok: false, error: `Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const item = (await res.json()) as GoogleEventItem;
    return { configured: true, ok: true, event: normalizeEvent(item) ?? undefined };
  } catch (e) {
    return { configured: true, ok: false, error: (e as Error).message };
  }
}

export function hasCalendarCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  const { credentialsPath } = getPaths(env);
  return existsSync(credentialsPath);
}

export function saveCalendarCredentials(
  clientId: string,
  clientSecret: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const { credentialsPath } = getPaths(env);
  const payload = {
    web: {
      client_id: clientId.trim(),
      client_secret: clientSecret.trim(),
      auth_uri: 'https://accounts.google.com/o/oauth2/v2/auth',
      token_uri: DEFAULT_TOKEN_URI,
    },
  };
  writeFileSync(credentialsPath, JSON.stringify(payload, null, 2), 'utf8');
}

export function buildGoogleAuthUrl(redirectUri: string, state?: string, env: NodeJS.ProcessEnv = process.env): string {
  const { credentialsPath } = getPaths(env);
  if (!existsSync(credentialsPath)) {
    throw new Error('Google OAuth credentials not found. Enter your Client ID & Secret in Settings or add server/credentials.json.');
  }
  const rawCreds = JSON.parse(readFileSync(credentialsPath, 'utf8')) as CredentialsFile;
  const creds = rawCreds.installed ?? rawCreds.web ?? rawCreds;
  if (!creds.client_id) throw new Error('credentials.json is missing client_id');
  const params = new URLSearchParams({
    client_id: creds.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/calendar',
    access_type: 'offline',
    prompt: 'consent',
    ...(state ? { state } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleCode(
  code: string,
  redirectUri: string,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { credentialsPath, tokenPath } = getPaths(env);
  const rawCreds = JSON.parse(readFileSync(credentialsPath, 'utf8')) as CredentialsFile;
  const creds = rawCreds.installed ?? rawCreds.web ?? rawCreds;
  const body = new URLSearchParams({
    code,
    client_id: creds.client_id ?? '',
    client_secret: creds.client_secret ?? '',
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetchFn(creds.token_uri || DEFAULT_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`Google token exchange failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const tok = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number; token_type?: string };
  const saved: TokenFile = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    expiry_date: tok.expires_in ? Date.now() + tok.expires_in * 1000 : undefined,
    token_type: tok.token_type ?? 'Bearer',
  };
  writeFileSync(tokenPath, JSON.stringify(saved, null, 2), 'utf8');
}

export function disconnectCalendar(env: NodeJS.ProcessEnv = process.env): void {
  const { tokenPath } = getPaths(env);
  if (existsSync(tokenPath)) unlinkSync(tokenPath);
}

export async function deleteEvent(
  eventId: string,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; ok: boolean; error?: string }> {
  if (!isCalendarConfigured(env)) {
    return { configured: false, ok: false, error: 'Google Calendar is not configured.' };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const res = await fetchFn(`${CALENDAR_API}/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return { configured: true, ok: false, error: `Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    return { configured: true, ok: true };
  } catch (e) {
    return { configured: true, ok: false, error: (e as Error).message };
  }
}
