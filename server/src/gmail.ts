import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export interface EmailSummary {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  date: string;
}

export interface EmailDetail extends EmailSummary {
  body: string;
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

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

interface GmailMessageResponse {
  id?: string;
  snippet?: string;
  payload?: {
    headers?: GmailHeader[];
    mimeType?: string;
    body?: { data?: string };
    parts?: GmailMessagePart[];
  };
}

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function getPaths(env: NodeJS.ProcessEnv = process.env) {
  return {
    credentialsPath: env.GOOGLE_CREDENTIALS_PATH || './credentials.json',
    tokenPath: env.GOOGLE_TOKEN_PATH || './token.json',
  };
}

export function isGmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const { credentialsPath, tokenPath } = getPaths(env);
  return existsSync(credentialsPath) && existsSync(tokenPath);
}

async function getAccessToken(fetchFn: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const { credentialsPath, tokenPath } = getPaths(env);
  const rawCreds = JSON.parse(readFileSync(credentialsPath, 'utf8')) as CredentialsFile;
  const creds = rawCreds.installed ?? rawCreds.web ?? rawCreds;
  const token = JSON.parse(readFileSync(tokenPath, 'utf8')) as TokenFile;
  const now = Date.now();
  const isExpired =
    !token.access_token || (typeof token.expiry_date === 'number' && token.expiry_date <= now + 60_000);
  if (!isExpired && token.access_token) {
    return token.access_token;
  }

  const clientId = creds.client_id ?? '';
  const clientSecret = creds.client_secret ?? '';
  if (!token.refresh_token || !clientId || !clientSecret) {
    if (token.access_token) return token.access_token;
    throw new Error('Google OAuth token expired and cannot be refreshed.');
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: token.refresh_token,
    grant_type: 'refresh_token',
  });
  const res = await fetchFn(creds.token_uri || DEFAULT_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`OAuth token refresh failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const refreshed = (await res.json()) as { access_token: string; expires_in?: number; token_type?: string };
  const updated: TokenFile = {
    ...token,
    access_token: refreshed.access_token,
    expiry_date: now + (refreshed.expires_in ?? 3600) * 1000,
    ...(refreshed.token_type ? { token_type: refreshed.token_type } : {}),
  };
  try {
    writeFileSync(tokenPath, JSON.stringify(updated, null, 2), 'utf8');
  } catch {
    // Ignore write failure on read-only mounts.
  }
  return refreshed.access_token;
}

function headerValue(headers: GmailHeader[] | undefined, name: string): string {
  const target = name.toLowerCase();
  return headers?.find((h) => h.name?.toLowerCase() === target)?.value ?? '';
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function extractBodyText(payload?: GmailMessageResponse['payload']): string {
  if (!payload) return '';
  if (payload.body?.data && (!payload.mimeType || payload.mimeType === 'text/plain')) {
    return decodeBase64Url(payload.body.data);
  }
  const queue: GmailMessagePart[] = [...(payload.parts ?? [])];
  let htmlFallback = '';
  while (queue.length > 0) {
    const part = queue.shift()!;
    if (part.mimeType === 'text/plain' && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
    if (!htmlFallback && part.mimeType === 'text/html' && part.body?.data) {
      htmlFallback = decodeBase64Url(part.body.data).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (part.parts?.length) queue.push(...part.parts);
  }
  if (htmlFallback) return htmlFallback;
  if (payload.body?.data) return decodeBase64Url(payload.body.data);
  return '';
}

export async function listRecentEmails(
  maxResults = 5,
  query = '',
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; emails: EmailSummary[]; error?: string }> {
  if (!isGmailConfigured(env)) {
    return { configured: false, emails: [] };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const params = new URLSearchParams({
      maxResults: String(Math.max(1, Math.min(20, maxResults))),
      ...(query.trim() ? { q: query.trim() } : {}),
    });
    const listRes = await fetchFn(`${GMAIL_API}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!listRes.ok) {
      return { configured: true, emails: [], error: `Gmail API ${listRes.status}: ${(await listRes.text()).slice(0, 200)}` };
    }
    const listData = (await listRes.json()) as { messages?: Array<{ id?: string }> };
    const ids = (listData.messages ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
    if (ids.length === 0) return { configured: true, emails: [] };

    const emails = await Promise.all(
      ids.map(async (id): Promise<EmailSummary | null> => {
        const metaParams = new URLSearchParams({ format: 'metadata' });
        metaParams.append('metadataHeaders', 'From');
        metaParams.append('metadataHeaders', 'Subject');
        metaParams.append('metadataHeaders', 'Date');
        const msgRes = await fetchFn(`${GMAIL_API}/${encodeURIComponent(id)}?${metaParams.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!msgRes.ok) return null;
        const msg = (await msgRes.json()) as GmailMessageResponse;
        const headers = msg.payload?.headers;
        return {
          id: msg.id || id,
          from: headerValue(headers, 'From'),
          subject: headerValue(headers, 'Subject') || '(No subject)',
          snippet: msg.snippet ?? '',
          date: headerValue(headers, 'Date'),
        };
      }),
    );

    return { configured: true, emails: emails.filter((e): e is EmailSummary => e !== null) };
  } catch (e) {
    return { configured: true, emails: [], error: (e as Error).message };
  }
}

export async function readEmail(
  id: string,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ configured: boolean; email?: EmailDetail; error?: string }> {
  if (!isGmailConfigured(env)) {
    return { configured: false };
  }
  try {
    const token = await getAccessToken(fetchFn, env);
    const res = await fetchFn(`${GMAIL_API}/${encodeURIComponent(id)}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return { configured: true, error: `Gmail API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const msg = (await res.json()) as GmailMessageResponse;
    const headers = msg.payload?.headers;
    const body = extractBodyText(msg.payload) || msg.snippet || '';
    return {
      configured: true,
      email: {
        id: msg.id || id,
        from: headerValue(headers, 'From'),
        subject: headerValue(headers, 'Subject') || '(No subject)',
        snippet: msg.snippet ?? '',
        date: headerValue(headers, 'Date'),
        body: body.slice(0, 4000),
      },
    };
  } catch (e) {
    return { configured: true, error: (e as Error).message };
  }
}
