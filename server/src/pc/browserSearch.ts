import { searchWeb, type SearchResult } from './browser.ts';
import { evaluateSafety, type SafetyConfig } from './safety.ts';

const NAMES = 'firefox|(?:google )?chrome|(?:microsoft )?edge|opera(?: gx)?|brave|(?:the |my |a )?(?:web )?browser';
const START = new RegExp(
  String.raw`^(?:(?:open|launch|start)\s+(?<opened>${NAMES})\s+and\s+)?(?<verb>search|google|look up|find)(?:\s+(?:on|in|with|using)\s+(?<early>${NAMES}))?(?:\s+the web)?(?<for>\s+for)?\s+(?<rest>.+)$`,
  'i',
);
const LATE = new RegExp(String.raw`\s+(?:on|in|with|using)\s+(?<late>${NAMES})$`, 'i');
/** "..., I prefer mobalytics", "... preferably on reddit" */
const PREFERS =
  /[\s,.;]+(?:(?:and|but)\s+)?(?:i(?:['’]d)?\s+(?:really\s+)?(?:prefer|like|want)|preferably|ideally)\s+(?:(?:it|them|one|something)\s+)?(?:(?:from|on|to use|using)\s+)?(?<site>[\w.-]+(?:\s[\w.-]+)?)$/i;
/** More to do than search, so that is for the model. */
const MORE_TO_DO = /\b(?:and|then)\s+(?:then\s+)?(?:open|click|play|type|send|save|tell|read|summari[sz]e|compare|write|copy|download|remind|add)\b/i;

export interface BrowserSearch {
  query: string;
  /** As the person said it. */
  browser?: string;
  site?: string;
}

/** Understands a whole search request, so the browser, the search and the favourite site are one action. */
export function parseBrowserSearch(text: string): BrowserSearch | null {
  const m = START.exec(text.trim())?.groups;
  if (!m || MORE_TO_DO.test(m.rest)) return null;
  let rest = m.rest;
  const site = PREFERS.exec(rest);
  if (site) rest = rest.slice(0, site.index);
  const late = LATE.exec(rest);
  if (late) rest = rest.slice(0, late.index);
  const browser = m.opened ?? m.early ?? late?.groups?.late;
  const verb = m.verb.toLowerCase();
  // "search my notes" and "find my keys" are not about the web. Naming a browser makes it clear.
  if (!browser && (verb === 'find' || (verb === 'search' && !m.for))) return null;
  const query = rest.replace(/[\s,.;]+$/, '').trim();
  if (!query) return null;
  return { query, ...(browser ? { browser } : {}), ...(site?.groups ? { site: site.groups.site.replace(/\.+$/, '') } : {}) };
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** Whether an address is on the site someone named, also with a typing mistake ("mobalitycs"). */
export function isOnSite(url: string, site: string): boolean {
  const wanted = site.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return false;
  }
  if (host === wanted || host.endsWith(`.${wanted}`)) return true;
  const name = wanted.replace(/\.[a-z]{2,}$/, '').replace(/[^a-z0-9]/g, '');
  return host
    .split('.')
    .slice(0, -1)
    .some((part) => distance(part.replace(/-/g, ''), name) <= Math.floor(name.length / 5));
}

/** The best page for the search on that site, or null. Nothing opens on the screen for this. */
export async function findOnSite(query: string, site: string, config?: SafetyConfig): Promise<SearchResult | null> {
  const found = await Promise.race([
    searchWeb(`${query} ${site}`).catch(() => null),
    new Promise<null>((r) => setTimeout(() => r(null), 8000).unref()),
  ]);
  return (
    found?.results.find(
      (r) => isOnSite(r.url, site) && evaluateSafety({ tool: 'open_url', args: { url: r.url }, config }).decision === 'allow',
    ) ?? null
  );
}
