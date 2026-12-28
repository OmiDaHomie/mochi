import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { isPrivateOrLocalIp } from './browser.ts';
import { getLiveConfig } from './overlayBus.ts';
import { isBlockedUrl } from './safety.ts';

let context: BrowserContext | null = null;
let page: Page | null = null;

function findInstalledBrowser(): { channel?: 'msedge' | 'chrome'; executablePath?: string } {
  const candidates = [
    `${process.env['ProgramFiles(x86)'] ?? ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles ?? ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles ?? ''}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)'] ?? ''}\\Google\\Chrome\\Application\\chrome.exe`,
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return { executablePath: c };
  }
  return { channel: 'msedge' };
}

export async function validateBrowserUrl(
  rawUrl: string,
  lookupFn: typeof lookup = lookup,
): Promise<string> {
  const trimmed = rawUrl.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed.');
  }
  if (isBlockedUrl(parsed.toString())) {
    throw new Error(`Blocked for safety: "${parsed.hostname}" is on the protected password/banking blocklist.`);
  }
  if (isPrivateOrLocalIp(parsed.hostname)) {
    throw new Error(`Blocked for safety: "${parsed.hostname}" is a private or local network address.`);
  }
  const addrs = await lookupFn(parsed.hostname, { all: true }).catch(() => []);
  for (const a of addrs) {
    if (isPrivateOrLocalIp(a.address)) {
      throw new Error(`Blocked for safety: "${parsed.hostname}" resolves to a private network address.`);
    }
  }
  return parsed.toString();
}

export async function shouldAllowNavigation(
  url: string,
  isNavigation: boolean,
  lookupFn: typeof lookup = lookup,
): Promise<boolean> {
  if (!isNavigation) return true;
  try {
    await validateBrowserUrl(url, lookupFn);
    return true;
  } catch {
    return false;
  }
}

async function ensurePage(headless = false): Promise<Page> {
  if (page && !page.isClosed()) return page;
  const profileDir = join(process.cwd(), 'workspace', 'mochi-browser-profile');
  mkdirSync(profileDir, { recursive: true });
  const browserCfg = findInstalledBrowser();
  const b = getLiveConfig().displayBounds;

  if (context) {
    try {
      page = context.pages()[0] ?? (await context.newPage());
    } catch {
      context = null;
      page = null;
    }
  }

  if (!context) {
    context = await chromium.launchPersistentContext(profileDir, {
      ...browserCfg,
      headless,
      viewport: { width: 1280, height: 800 },
      ...(b ? { args: [`--window-position=${Math.round(b.x + 40)},${Math.round(b.y + 40)}`] } : {}),
    });
    context.on('close', () => {
      context = null;
      page = null;
    });
    page = context.pages()[0] ?? (await context.newPage());
  }

  if (!page) {
    throw new Error('Could not open browser page.');
  }
  await page.route('**/*', async (route) => {
    const req = route.request();
    const isNav = req.isNavigationRequest() || req.resourceType() === 'document';
    const ok = await shouldAllowNavigation(req.url(), isNav);
    if (!ok) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  return page;
}

export interface PageSnapshot {
  text: string;
  interactive: Array<{ kind: string; label: string; selector: string }>;
}

export async function readPageSnapshot(
  p: Pick<Page, 'evaluate'>,
  maxTextChars = 3000,
  maxInteractive = 30,
): Promise<PageSnapshot> {
  return p.evaluate(
    ({ maxText, maxLinks }) => {
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, maxText);
      const interactive: Array<{ kind: string; label: string; selector: string }> = [];
      const els = document.querySelectorAll('a[href], button, input:not([type="hidden"]), textarea, select');
      for (const el of Array.from(els).slice(0, maxLinks)) {
        const tag = el.tagName.toLowerCase();
        const label = (
          (el as HTMLElement).innerText ||
          el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('name') ||
          el.getAttribute('title') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);
        if (!label && tag !== 'input') continue;
        const id = el.getAttribute('id');
        const name = el.getAttribute('name');
        const selector = id ? `#${id}` : name ? `${tag}[name="${name}"]` : tag;
        interactive.push({ kind: tag, label: label || selector, selector });
      }
      return { text, interactive };
    },
    { maxText: maxTextChars, maxLinks: maxInteractive },
  );
}

const BOT_CHECK_TITLE =
  /^just a moment|not a bot\b|attention required.*cloudflare|verify(?:ing)? (?:that )?you are (?:a )?human|are you a robot|checking your browser/i;

/** Says so when a site showed a bot check instead of its page, so the model doesn't take it for the page. */
export function botCheckError(title: string): string | undefined {
  return BOT_CHECK_TITLE.test(title.trim())
    ? 'This site shows a bot check, so its page could not be read. Answer from what you already have, or tell the user you could not read it.'
    : undefined;
}

export async function browserOpen(
  rawUrl: string,
  opts?: { headless?: boolean; lookupFn?: typeof lookup },
): Promise<{ ok: boolean; url: string; title: string; error?: string } & PageSnapshot> {
  const safeUrl = await validateBrowserUrl(rawUrl, opts?.lookupFn);
  const p = await ensurePage(opts?.headless ?? false);
  await p.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  const finalUrl = p.url();
  if (finalUrl && finalUrl !== 'about:blank') {
    await validateBrowserUrl(finalUrl, opts?.lookupFn);
  }
  const title = await p.title().catch(() => '');
  let snapshot: PageSnapshot = { text: '', interactive: [] };
  const error = botCheckError(title);
  if (error) return { ok: false, error, url: safeUrl, title, ...snapshot };
  try {
    snapshot = await readPageSnapshot(p, 1500, 12);
  } catch {
    // Slow JS page fallback
  }
  return { ok: true, url: finalUrl, title, ...snapshot };
}

export async function browserRead(): Promise<{
  ok: boolean;
  url: string;
  title: string;
  error?: string;
} & PageSnapshot> {
  if (!page || page.isClosed()) {
    throw new Error('No browser page is open yet. Call browser_open first.');
  }
  const url = page.url();
  if (isBlockedUrl(url)) {
    throw new Error('Blocked for safety: current page is on the protected blocklist.');
  }
  const title = await page.title();
  const error = botCheckError(title);
  if (error) return { ok: false, error, url, title, text: '', interactive: [] };
  const data = await readPageSnapshot(page, 3000, 30);
  return { ok: true, url, title, text: data.text, interactive: data.interactive };
}

export async function browserClick(target: string): Promise<{ ok: boolean; message: string; url: string }> {
  if (!page || page.isClosed()) {
    throw new Error('No browser page is open yet. Call browser_open first.');
  }
  const q = target.trim();
  if (!q) throw new Error('target is required');
  // Prefer visible text/role match first, fall back to CSS selector
  const byRole = page.getByRole('button', { name: q }).or(page.getByRole('link', { name: q })).first();
  if ((await byRole.count()) > 0) {
    await byRole.click({ timeout: 8000 });
  } else {
    await page.locator(q).first().click({ timeout: 8000 });
  }
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
  return { ok: true, message: `Clicked "${q}".`, url: page.url() };
}

export async function browserFill(
  field: string,
  value: string,
): Promise<{ ok: boolean; message: string }> {
  if (!page || page.isClosed()) {
    throw new Error('No browser page is open yet. Call browser_open first.');
  }
  const q = field.trim();
  if (!q) throw new Error('field is required');
  const byLabel = page.getByLabel(q).or(page.getByPlaceholder(q)).first();
  if ((await byLabel.count()) > 0) {
    await byLabel.fill(value, { timeout: 8000 });
  } else {
    await page.locator(q).first().fill(value, { timeout: 8000 });
  }
  return { ok: true, message: `Filled "${q}".` };
}

export async function browserClose(): Promise<{ ok: boolean; message: string }> {
  if (context) {
    await context.close().catch(() => {});
    context = null;
    page = null;
  }
  return { ok: true, message: 'Closed Mochi browser.' };
}
