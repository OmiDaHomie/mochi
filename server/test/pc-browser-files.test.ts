import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listUserFiles, readUserFile, resolveSafeUserPath } from '../src/pc/desktopFiles.ts';
import { botCheckError } from '../src/pc/browser.ts';
import { readPageSnapshot, shouldAllowNavigation, validateBrowserUrl } from '../src/pc/playwrightBrowser.ts';

describe('Desktop files scoping & Playwright browser guards', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('allows reading files inside safe roots and blocks sensitive files & traversal', () => {
    const base = mkdtempSync(join(tmpdir(), 'mochi-files-'));
    dirs.push(base);
    const desktop = join(base, 'Desktop');
    const ssh = join(desktop, '.ssh');
    mkdirSync(ssh, { recursive: true });
    writeFileSync(join(desktop, 'notes.txt'), 'Buy oolong tea', 'utf8');
    writeFileSync(join(desktop, '.env'), 'SECRET=123', 'utf8');
    writeFileSync(join(desktop, 'credentials.json'), '{}', 'utf8');
    writeFileSync(join(ssh, 'id_rsa'), 'PRIVATE', 'utf8');

    const roots = { desktop, documents: join(base, 'Documents'), downloads: join(base, 'Downloads'), workspace: join(base, 'workspace') };

    const listed = listUserFiles('desktop', roots);
    expect(listed.entries.map((e) => e.name)).toEqual(['notes.txt']);

    const read = readUserFile('desktop/notes.txt', roots);
    expect(read.content).toBe('Buy oolong tea');

    expect(() => resolveSafeUserPath('desktop/.env', roots)).toThrow(/protected/i);
    expect(() => resolveSafeUserPath('desktop/credentials.json', roots)).toThrow(/protected/i);
    expect(() => resolveSafeUserPath('desktop/.ssh/id_rsa', roots)).toThrow(/protected/i);
    expect(() => resolveSafeUserPath(join(base, '..', 'Windows', 'System32'), roots)).toThrow(/Access denied/i);
  });

  it('blocks banking/password domains and DNS-resolved private IPs in browser_open', async () => {
    await expect(validateBrowserUrl('https://paypal.com')).rejects.toThrow(/blocklist/i);
    await expect(validateBrowserUrl('https://1password.com')).rejects.toThrow(/blocklist/i);
    await expect(validateBrowserUrl('http://127.0.0.1:8787')).rejects.toThrow(/private or local/i);
    await expect(
      validateBrowserUrl('https://rebind.example', async () => [{ address: '192.168.1.10', family: 4 }] as never),
    ).rejects.toThrow(/private network/i);

    const ok = await validateBrowserUrl('https://example.com', async () => [{ address: '93.184.216.34', family: 4 }] as never);
    expect(ok).toBe('https://example.com/');
  });

  it('blocks redirect/navigation requests to private IPs or blocked domains', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }] as never;
    expect(await shouldAllowNavigation('https://example.com', true, publicLookup)).toBe(true);
    expect(await shouldAllowNavigation('http://127.0.0.1:8787/health', true, publicLookup)).toBe(false);
    expect(await shouldAllowNavigation('https://paypal.com/signin', true, publicLookup)).toBe(false);
    expect(await shouldAllowNavigation('http://127.0.0.1:8787/icon.png', false, publicLookup)).toBe(true);
  });

  it('recognises a bot check shown instead of the page', () => {
    for (const t of ['Just a moment...', "Making sure you're not a bot!", 'Attention Required! | Cloudflare']) {
      expect(botCheckError(t)).toMatch(/could not be read/);
    }
    for (const t of ['PoE 2 Class Tier List (1.0)', 'Amazon - Path of Exile 2 Wiki', '']) expect(botCheckError(t)).toBeUndefined();
  });

  it('readPageSnapshot passes maxTextChars and maxInteractive bounds to page.evaluate', async () => {
    const fakePage = {
      evaluate: async (_fn: unknown, opts: { maxText: number; maxLinks: number }) => ({
        text: `len=${opts.maxText}`,
        interactive: [{ kind: 'a', label: `links=${opts.maxLinks}`, selector: 'a' }],
      }),
    };
    const preview = await readPageSnapshot(fakePage as never, 1500, 12);
    expect(preview).toEqual({
      text: 'len=1500',
      interactive: [{ kind: 'a', label: 'links=12', selector: 'a' }],
    });
  });
});
