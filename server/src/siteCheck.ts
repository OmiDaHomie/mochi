import { normalizeUrl, urlsIn } from './contentTrust.ts';
import { fetchWebpage, searchWeb, type SearchResult } from './pc/browser.ts';

/** Words that ask for something to open but don't say what. */
const FILLER =
  /\b(?:hey|hi|mochi|please|ok|okay|yes|yeah|sure|can|could|would|you|open|launch|start|visit|show|go|to|up|for|me|my|the|a|it|that|this|one|now|in|on|browser|firefox|chrome|edge|website|site|page|tab)\b/gi;

const words = (text: string) => text.replace(FILLER, ' ').replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();
const hostOf = (url: string) => url.split(/[/?#]/)[0];

/** "mail.google.com" as "google.com", "news.bbc.co.uk" as "bbc.co.uk". */
function siteOf(host: string): string {
  const parts = host.split('.');
  const shortEnd = parts.length > 2 && parts.at(-1)!.length === 2 && parts.at(-2)!.length <= 3;
  return parts.slice(shortEnd ? -3 : -2).join('.');
}

export interface SiteProblem {
  ok: false;
  error: string;
  results?: SearchResult[];
}

/**
 * Models make up addresses that look right. Before one is opened, it has to be in `known` (what the user wrote and
 * what tools returned), or belong to a site that a search for the request finds. Returns null when it is fine.
 */
export async function checkAddress(rawUrl: string, asked: string, known: string[]): Promise<SiteProblem | null> {
  const url = normalizeUrl(rawUrl);
  const seen = new Set(known.flatMap((text) => [...urlsIn(text)]));
  if (seen.has(url)) return null;

  const site = siteOf(hostOf(url));
  let results: SearchResult[] | undefined;
  if (![...seen].some((u) => siteOf(hostOf(u)) === site)) {
    const query = words(asked).slice(0, 150) || site;
    const found = await searchWeb(query);
    if (!found.ok || found.results.length === 0) {
      // Can't check, so only a site the user named will do: "open linkedin" and linkedin.com.
      if (words(asked).toLowerCase().replace(/ /g, '').includes(site.split('.')[0])) return null;
      return { ok: false, error: 'Nothing was opened: this address could not be checked. Ask the user for the address.' };
    }
    results = found.results;
    if (!results.some((r) => siteOf(hostOf(normalizeUrl(r.url))) === site)) {
      return {
        ok: false,
        error: 'Nothing was opened: that address is not a site for this request. If one of these results is what the user wants, open its exact url. Otherwise ask the user.',
        results,
      };
    }
  }

  // The site is real, but the page may still be made up.
  if (url === hostOf(url)) return null;
  const page = await fetchWebpage(rawUrl);
  if (page.ok || !/^HTTP (?:404|410)$/.test(page.error ?? '')) return null;
  return { ok: false, error: `Nothing was opened: that page does not exist. The site itself is https://${hostOf(url)}`, ...(results ? { results } : {}) };
}
