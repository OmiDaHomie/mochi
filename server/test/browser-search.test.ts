import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChat } from '../src/agent.ts';
import { openDb, type StoredMessage } from '../src/db.ts';
import { searchWeb } from '../src/pc/browser.ts';
import { isOnSite } from '../src/pc/browserSearch.ts';
import type { PlatformAdapter } from '../src/pc/platform.ts';
import { runPowerShell } from '../src/pc/psWorker.ts';
import { routeFastCommand } from '../src/pc/router.ts';
import { WindowsPlatformAdapter } from '../src/pc/windows.ts';

vi.mock('../src/pc/psWorker.ts', () => ({ runPowerShell: vi.fn(async () => 'named') }));
vi.mock('../src/pc/browser.ts', async (original) => ({ ...(await original<object>()), searchWeb: vi.fn() }));

const MOBALYTICS = 'https://mobalytics.gg/poe-2/builds/huntress';
const results = (...urls: string[]) => ({ ok: true, query: '', results: urls.map((url) => ({ url, title: 'Huntress builds', snippet: '' })) });
const ASKED = 'Can you search on firefox for poe2 builds for huntress, I prefer mobalitycs';

beforeEach(() => void vi.mocked(searchWeb).mockReset().mockResolvedValue(results('https://www.reddit.com/r/poe', MOBALYTICS)));

describe('a browser search is one action', () => {
  it.each([
    [ASKED, { query: 'poe2 builds for huntress', browser: 'firefox', site: 'mobalitycs' }],
    ['open firefox and search for poe2 builds', { query: 'poe2 builds', browser: 'firefox' }],
    ['search poe2 builds on chrome please', { query: 'poe2 builds', browser: 'chrome' }],
    ['google the best ramen in my browser, preferably on reddit', { query: 'the best ramen', browser: 'my browser', site: 'reddit' }],
    ['search for local whisper benchmarks', { query: 'local whisper benchmarks' }],
    ['look up rock and roll history', { query: 'rock and roll history' }],
  ])('"%s"', (text, args) => expect(routeFastCommand(text)).toEqual({ tool: 'web_search', args }));

  it.each(['search my notes', 'find my keys', 'search on firefox for a recipe and then save it as a note'])('leaves "%s" to the model', (text) => {
    expect(routeFastCommand(text)).toBeNull();
  });

  it('opens an address in the named browser', () => {
    expect(routeFastCommand('open youtube.com in firefox')).toEqual({ tool: 'open_url', args: { url: 'youtube.com', browser: 'firefox' } });
  });

  it('knows a site by its name, also misspelled, but not a different one', () => {
    for (const site of ['mobalytics', 'mobalitycs', 'Mobalytics.gg', 'mobalytics gg']) expect(isOnSite(MOBALYTICS, site), site).toBe(true);
    expect(isOnSite('https://maxroll.gg/poe2', 'mobalytics')).toBe(false);
    expect(isOnSite('https://example.com/mobalytics', 'mobalytics')).toBe(false);
  });
});

describe('what opens on the screen', () => {
  const setup = (script: StoredMessage[] = []) => {
    const opened: string[] = [];
    const note = (what: string) => async (value: string, browser?: string) => {
      opened.push([what, value, browser].filter(Boolean).join(' '));
      return { ok: true, url: value, resolved: value, message: `${what} ${value}.` };
    };
    const pcAdapter = { os: 'windows', openApp: note('app'), openUrl: note('page'), webSearch: note('search') } as unknown as PlatformAdapter;
    const ask = (text: string) =>
      runChat(
        { db: openDb(':memory:'), chat: async () => script.shift()!, pcAdapter, auditLogPath: join(mkdtempSync(join(tmpdir(), 'mochi-one-')), 'a.log') },
        { text },
        () => {},
      );
    return { opened, ask };
  };
  const call = (name: string, args: Record<string, unknown>): StoredMessage => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });

  it('is only the page on the site they prefer', async () => {
    const t = setup();
    const r = await t.ask(ASKED);
    expect(t.opened).toEqual([`page ${MOBALYTICS} firefox`]);
    expect(r.status === 'complete' && r.reply.say).toBe('Opened "Huntress builds" on mobalytics.gg.');
  });

  it('is one search when that site has nothing, or the lookup fails', async () => {
    vi.mocked(searchWeb).mockResolvedValueOnce(results('https://maxroll.gg/poe2')).mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 2; i++) {
      const t = setup();
      await t.ask(ASKED);
      expect(t.opened).toEqual(['search poe2 builds for huntress mobalitycs firefox']);
    }
  });

  it('stays one thing when the model wants three steps', async () => {
    const t = setup([
      call('pc_open_app', { name: 'firefox' }),
      call('pc_web_search', { query: 'poe2 huntress', browser: 'firefox' }),
      call('pc_open_url', { url: 'https://example.com/other' }),
      { role: 'assistant', content: 'There you go.' },
    ]);
    await t.ask('I need some poe2 huntress builds, could you get firefox to search that');
    expect(t.opened).toEqual(['search poe2 huntress firefox']);
  });

  it('still opens the browser alone when that is all they want', async () => {
    const t = setup([call('pc_open_app', { name: 'firefox' }), { role: 'assistant', content: 'Open.' }]);
    await t.ask('I would love to have firefox on my screen');
    expect(t.opened).toEqual(['app firefox']);
  });
});

describe('starting the browser', () => {
  it('passes the page along in one piece, and says when it had to use another browser', async () => {
    const ps = vi.mocked(runPowerShell);
    const pc = new WindowsPlatformAdapter();
    expect((await pc.webSearch(`a "b" 'c'`, 'my firefox')).message).toContain('in Firefox');
    const env = ps.mock.lastCall![1]!.env!;
    expect(env.MOCHI_BROWSER).toBe('firefox');
    expect(env.MOCHI_URL).not.toMatch(/["'\s]/);
    ps.mockResolvedValueOnce('');
    expect((await pc.openUrl('example.com', 'chrome')).message).toContain("Chrome didn't start");
    ps.mockResolvedValueOnce('');
    expect((await pc.openUrl('example.com')).message).toBe('Opened https://example.com/.');
  });
});
