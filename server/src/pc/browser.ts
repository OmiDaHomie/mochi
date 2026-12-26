import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { isBlockedUrl } from './safety.ts';

export type LookupFn = (hostname: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>;

const MAX_TEXT_CHARS = 2500;
const FETCH_TIMEOUT_MS = 8000;

export interface FetchWebpageResult {
  ok: boolean;
  url: string;
  title?: string;
  text?: string;
  error?: string;
}

const PRIVATE_NETS = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT / Tailscale
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE_NETS.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback and the old IPv4-compatible form
  ['64:ff9b::', 96], // NAT64, which wraps any IPv4 address
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE_NETS.addSubnet(net, bits, 'ipv6');
}

export function isPrivateOrLocalIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  if (isIPv4(clean)) return PRIVATE_NETS.check(clean, 'ipv4');
  // BlockList also matches IPv4-mapped addresses (::ffff:7f00:1) against the IPv4 rules.
  if (isIPv6(clean)) return PRIVATE_NETS.check(clean.replace(/%.*$/, ''), 'ipv6');
  return false;
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripHtml(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : undefined;

  const cleaned = decodeEntities(
    html
      .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();

  return {
    ...(title ? { title } : {}),
    text: cleaned.length > MAX_TEXT_CHARS ? `${cleaned.slice(0, MAX_TEXT_CHARS - 3)}...` : cleaned,
  };
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function unwrapDdgUrl(rawHref: string): string {
  const decoded = decodeEntities(rawHref.trim());
  try {
    const u = new URL(decoded.startsWith('//') ? `https:${decoded}` : decoded, 'https://html.duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    return uddg || u.toString();
  } catch {
    return decoded;
  }
}

export async function searchWeb(
  query: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; query: string; results: SearchResult[]; error?: string }> {
  const clean = query.trim();
  if (!clean) return { ok: false, query, results: [], error: 'Query is required.' };
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(clean)}`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'text/html', 'User-Agent': 'MochiLocal/1.0' },
    });
    if (!res.ok) {
      return { ok: false, query: clean, results: [], error: `HTTP ${res.status}` };
    }
    const html = await res.text();
    const linkMatches = [...html.matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    const snippetMatches = [...html.matchAll(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];

    const results: SearchResult[] = [];
    for (let i = 0; i < Math.min(5, linkMatches.length); i++) {
      const href = unwrapDdgUrl(linkMatches[i][1]);
      const title = decodeEntities(linkMatches[i][2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      const snippet = snippetMatches[i]
        ? decodeEntities(snippetMatches[i][1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
        : '';
      if (title && href) results.push({ title, url: href, snippet });
    }
    return { ok: true, query: clean, results };
  } catch (err) {
    return { ok: false, query: clean, results: [], error: err instanceof Error ? err.message : 'Search failed' };
  }
}

export async function fetchWebpage(
  rawUrl: string,
  deps?: { lookupFn?: LookupFn; fetchFn?: typeof fetch },
): Promise<FetchWebpageResult> {
  const input = rawUrl.trim();
  if (!input) return { ok: false, url: rawUrl, error: 'URL is required.' };

  let parsed: URL;
  try {
    parsed = new URL(input.startsWith('http://') || input.startsWith('https://') ? input : `https://${input}`);
  } catch {
    return { ok: false, url: rawUrl, error: 'Invalid URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, url: parsed.toString(), error: 'Only http and https URLs are allowed.' };
  }

  if (isBlockedUrl(parsed.toString())) {
    return { ok: false, url: parsed.toString(), error: `Blocked target: ${parsed.hostname}` };
  }

  if (isPrivateOrLocalIp(parsed.hostname)) {
    return { ok: false, url: parsed.toString(), error: `Blocked private or local address: ${parsed.hostname}` };
  }

  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isIPv4(cleanHost) && !isIPv6(cleanHost)) {
    const lookupFn = deps?.lookupFn ?? dnsLookup;
    try {
      const rawRecords = await lookupFn(cleanHost, { all: true });
      const records = Array.isArray(rawRecords) ? rawRecords : [rawRecords];
      if (!records.length) {
        return { ok: false, url: parsed.toString(), error: `DNS resolution returned no addresses for ${cleanHost}` };
      }
      for (const rec of records) {
        if (isPrivateOrLocalIp(rec.address)) {
          return {
            ok: false,
            url: parsed.toString(),
            error: `Blocked private or local address resolved for ${cleanHost} (${rec.address})`,
          };
        }
      }
    } catch (err) {
      return {
        ok: false,
        url: parsed.toString(),
        error: `DNS resolution failed for ${cleanHost}: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }
  }

  try {
    const fetchFn = deps?.fetchFn ?? fetch;
    const res = await fetchFn(parsed.toString(), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'text/html, text/plain;q=0.9', 'User-Agent': 'MochiLocal/1.0' },
    });
    if (!res.ok) {
      return { ok: false, url: parsed.toString(), error: `HTTP ${res.status}` };
    }
    const raw = await res.text();
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/plain')) {
      const text = raw.replace(/\s+/g, ' ').trim();
      return {
        ok: true,
        url: parsed.toString(),
        text: text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS - 3)}...` : text,
      };
    }
    const { title, text } = stripHtml(raw);
    return { ok: true, url: parsed.toString(), ...(title ? { title } : {}), text };
  } catch (err) {
    return { ok: false, url: parsed.toString(), error: err instanceof Error ? err.message : 'Fetch failed' };
  }
}
