import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { isBlockedUrl } from './safety.ts';

export type LookupFn = (hostname: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>;

const MAX_TEXT_CHARS = 2500;
const FETCH_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 3_000_000;
const MAX_REDIRECTS = 3;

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
    .replace(/&#(\d{1,7}|x[0-9a-f]{1,6});/gi, (all, n: string) => {
      const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/&(?:apos|rsquo|lsquo);/gi, "'");
}

function stripHtml(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : undefined;

  const text = decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|nav|footer|title)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/<(?:br|\/(?:p|div|li|tr|h[1-6]|section|table))\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  return { ...(title ? { title } : {}), text };
}

const BOT_CHECK_TITLE =
  /^just a moment|not a bot\b|attention required.*cloudflare|verify(?:ing)? (?:that )?you are (?:a )?human|are you a robot|checking your browser/i;

/** Says so when a site showed a bot check instead of its page, so the model doesn't take it for the page. */
export function botCheckError(title: string): string | undefined {
  return BOT_CHECK_TITLE.test(title.trim())
    ? 'This site shows a bot check, so its page could not be read. Answer from what you already have, or tell the user you could not read it.'
    : undefined;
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

/** Why Mochi must not read this address, if so. */
async function refusedUrl(parsed: URL, lookup?: LookupFn): Promise<string | undefined> {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Only http and https URLs are allowed.';
  }

  if (isBlockedUrl(parsed.toString())) {
    return `Blocked target: ${parsed.hostname}`;
  }

  if (isPrivateOrLocalIp(parsed.hostname)) {
    return `Blocked private or local address: ${parsed.hostname}`;
  }

  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isIPv4(cleanHost) && !isIPv6(cleanHost)) {
    const lookupFn = lookup ?? dnsLookup;
    try {
      const rawRecords = await lookupFn(cleanHost, { all: true });
      const records = Array.isArray(rawRecords) ? rawRecords : [rawRecords];
      if (!records.length) {
        return `DNS resolution returned no addresses for ${cleanHost}`;
      }
      for (const rec of records) {
        if (isPrivateOrLocalIp(rec.address)) {
          return `Blocked private or local address resolved for ${cleanHost} (${rec.address})`;
        }
      }
    } catch (err) {
      return `DNS resolution failed for ${cleanHost}: ${err instanceof Error ? err.message : 'unknown error'}`;
    }
  }
  return undefined;
}

/** Reads at most MAX_PAGE_BYTES, because a page can be any size. */
async function readBody(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let bytes = 0;
  while (bytes < MAX_PAGE_BYTES) {
    const { value, done } = await reader.read();
    if (done) return out + decoder.decode();
    bytes += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  void reader.cancel().catch(() => {});
  return out;
}

const COMMON_WORDS = new Set('the and for are was with that this what which who how does can you not from good best better any she her his him they them about there'.split(' '));

/** The parts of a page that say most about a question, in page order. */
function relevantText(text: string, about: string, maxChars: number): string {
  const words = [...new Set(about.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !COMMON_WORDS.has(w));
  const parts: string[] = [];
  for (const line of text.split('\n')) {
    if (parts.length > 0 && parts.at(-1)!.length + line.length < 350) parts[parts.length - 1] += ` ${line}`;
    else for (let i = 0; i < line.length; i += 600) parts.push(line.slice(i, i + 600));
  }
  const lower = parts.map((p) => p.toLowerCase());
  // A word on every line says little; a rare one points at the answer.
  const weight = words.map((w) => 1 / (1 + lower.filter((p) => p.includes(w)).length));
  const own = lower.map((p) => words.reduce((sum, w, k) => sum + (p.includes(w) ? weight[k] : 0), 0));
  // What follows a heading or a mention usually explains it.
  const order = parts.map((_, i) => i).sort((a, b) => own[b] + (own[b - 1] ?? 0) / 2 - own[a] - (own[a - 1] ?? 0) / 2 || a - b);
  const keep: number[] = [];
  let used = 0;
  for (const i of order) {
    if (used + parts[i].length > maxChars) break;
    used += parts[i].length + 1;
    keep.push(i);
  }
  return keep.sort((a, b) => a - b).map((i) => parts[i]).join('\n') || text.slice(0, maxChars);
}

export interface FetchDeps {
  lookupFn?: LookupFn;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** Return the parts about this instead of the start of the page. */
  about?: string;
  maxChars?: number;
}

/** Reads a public page in the background. Nothing opens on screen. */
export async function fetchWebpage(
  rawUrl: string,
  deps?: FetchDeps,
): Promise<FetchWebpageResult> {
  const input = rawUrl.trim();
  if (!input) return { ok: false, url: rawUrl, error: 'URL is required.' };

  let parsed: URL;
  try {
    parsed = new URL(input.startsWith('http://') || input.startsWith('https://') ? input : `https://${input}`);
  } catch {
    return { ok: false, url: rawUrl, error: 'Invalid URL.' };
  }

  try {
    const fetchFn = deps?.fetchFn ?? fetch;
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const signal = deps?.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
    let res: Response;
    for (let hop = 0; ; hop++) {
      const refused = await refusedUrl(parsed, deps?.lookupFn);
      if (refused) return { ok: false, url: parsed.toString(), error: refused };
      // Redirects are followed by hand, so each address passes the check above.
      res = await fetchFn(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { Accept: 'text/html, text/plain;q=0.9', 'User-Agent': 'MochiLocal/1.0' },
      });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!next) break;
      void res.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) return { ok: false, url: parsed.toString(), error: 'Too many redirects.' };
      parsed = new URL(next, parsed);
    }
    if (!res.ok) {
      return { ok: false, url: parsed.toString(), error: `HTTP ${res.status}` };
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType && !/text\/|html/.test(contentType)) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, url: parsed.toString(), error: 'Not a readable page.' };
    }
    const raw = await readBody(res);
    const { title, text } = contentType.includes('text/plain') ? { title: undefined, text: raw } : stripHtml(raw);
    const blocked = botCheckError(title ?? '');
    if (blocked) return { ok: false, url: parsed.toString(), error: blocked };
    const max = deps?.maxChars ?? MAX_TEXT_CHARS;
    const flat = text.replace(/\s+/g, ' ').trim();
    return {
      ok: true,
      url: parsed.toString(),
      ...(title ? { title } : {}),
      text: flat.length <= max ? flat : deps?.about ? relevantText(text, deps.about, max) : `${flat.slice(0, max - 3)}...`,
    };
  } catch (err) {
    return { ok: false, url: parsed.toString(), error: err instanceof Error ? err.message : 'Fetch failed' };
  }
}

const PAGES_TO_READ = 3;
const PAGE_CHARS = 1300;
/** Slow pages are left out, so an answer never waits long for them. */
const READ_DEADLINE_MS = 3500;

export interface ReadResult extends SearchResult {
  /** The parts of the page about the question, when the site let Mochi read it. */
  page?: string;
}

/** Searches, and reads the best results in the background, so Mochi can answer without opening anything. */
export async function searchAndRead(
  query: string,
  deps?: Pick<FetchDeps, 'fetchFn' | 'lookupFn'>,
): Promise<{ ok: boolean; query: string; results: ReadResult[]; error?: string }> {
  const found = await searchWeb(query, deps?.fetchFn);
  if (!found.ok) return found;
  const signal = AbortSignal.timeout(READ_DEADLINE_MS);
  const late = new Promise<null>((done) => signal.addEventListener('abort', () => done(null), { once: true }));
  const pages = await Promise.all(
    found.results.map((r) =>
      Promise.race([fetchWebpage(r.url, { ...deps, signal, about: query, maxChars: PAGE_CHARS }).catch(() => null), late]),
    ),
  );
  let left = PAGES_TO_READ;
  const results = found.results.map((r, i): ReadResult => {
    const text = pages[i]?.ok ? pages[i].text : '';
    return text && text.length > 200 && left-- > 0 ? { ...r, page: text } : r;
  });
  // Pages that could be read come first, so they are never what gets cut.
  return { ...found, results: results.sort((a, b) => Number(Boolean(b.page)) - Number(Boolean(a.page))) };
}
