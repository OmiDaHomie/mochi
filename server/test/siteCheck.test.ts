import { beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ ok: true, urls: [] as string[], queries: [] as string[], page: { ok: true } as object }));
vi.mock('../src/pc/browser.ts', async (load) => ({
  ...(await load<object>()),
  searchWeb: async (q: string) => (web.queries.push(q), { ok: web.ok, query: q, results: web.urls.map((url) => ({ title: 'T', url, snippet: '' })) }),
  fetchWebpage: async () => web.page,
}));

import { resumeApproval, runChat, type AgentEvent } from '../src/agent.ts';
import { openDb, type StoredMessage } from '../src/db.ts';
import type { PlatformAdapter } from '../src/pc/platform.ts';
import { checkAddress } from '../src/siteCheck.ts';

beforeEach(() => {
  web.ok = true;
  web.urls = ['https://www.poe2wiki.net/wiki/Path_of_Exile_2_Wiki'];
  web.queries = [];
  web.page = { ok: true };
});

describe('checking an address before it opens', () => {
  const ask = 'open the poe2 wiki for me';

  it('accepts what the user or a result gave, without searching', async () => {
    expect(await checkAddress('https://poe2wiki.net', 'open poe2wiki.net', ['open poe2wiki.net'])).toBeNull();
    expect(web.queries).toEqual([]);
  });

  it('searches for the request, accepts a real site and refuses a made-up one', async () => {
    expect(await checkAddress('https://www.poe2wiki.net', ask, [ask])).toBeNull();
    expect(web.queries).toEqual(['poe2 wiki']);
    expect(await checkAddress('https://pathofwarriors.com/wiki', ask, [ask])).toMatchObject({ ok: false, results: [{ url: web.urls[0] }] });
  });

  it('accepts a subdomain of a real site, but not another site under the same country ending', async () => {
    web.urls = ['https://www.google.com/gmail/about/', 'https://www.bbc.co.uk/news'];
    expect(await checkAddress('https://mail.google.com', 'open gmail', [])).toBeNull();
    expect(await checkAddress('https://made-up.co.uk', 'open gmail', [])).toMatchObject({ ok: false });
  });

  it('refuses a page that does not exist on a real site', async () => {
    web.page = { ok: false, error: 'HTTP 404' };
    expect(await checkAddress('https://www.poe2wiki.net/made/up', ask, [])).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });
    web.page = { ok: false, error: 'HTTP 403' };
    expect(await checkAddress('https://www.poe2wiki.net/real', ask, [])).toBeNull();
  });

  it('without a working search, opens only a site the user named', async () => {
    web.ok = false;
    web.urls = [];
    expect(await checkAddress('https://www.linkedin.com', 'open linkedin', [])).toBeNull();
    expect(await checkAddress('https://pathofwarriors.com', ask, [])).toMatchObject({ ok: false });
  });
});

describe('opening a site from chat', () => {
  const open = (url: string): Partial<StoredMessage> => ({ tool_calls: [{ function: { name: 'pc_open_url', arguments: { url } } }] });
  function chatWith(script: Array<Partial<StoredMessage>>, works = true) {
    const opened: string[] = [];
    const pcAdapter = {
      openUrl: async (url: string) => {
        if (!works) throw new Error('no browser');
        opened.push(url);
        return { ok: true, url, message: `Opened ${url}.` };
      },
    } as unknown as PlatformAdapter;
    const db = openDb(':memory:');
    const events: AgentEvent[] = [];
    const deps = {
      db, pcAdapter, auditLogPath: `${process.env.TEMP ?? '/tmp'}/mochi-site-check.log`,
      chat: async ({ onToken }: { onToken?: (t: string) => void }) => {
        const m = { role: 'assistant' as const, content: '', ...script.shift()! };
        if (m.content) onToken?.(m.content);
        return m;
      },
    };
    const said = () => events.filter((e) => e.event === 'say').map((e) => (e.data as { text: string }).text).join('');
    return { deps, opened, said, events, run: (text: string) => runChat(deps, { text }, (e) => events.push(e)) };
  }

  it('never opens a made-up address, or says it did', async () => {
    const c = chatWith([open('https://pathofwarriors.com/wiki'), open('https://poe2-wiki.example.com'), { content: 'Opened the wiki for you.' }]);
    expect((await c.run('open the poe2 wiki for me')).status).toBe('complete');
    expect(c.opened).toEqual([]);
    expect(c.said()).toMatch(/^I couldn't open that/);
  });

  it('after a made-up address, asks before opening the real one it found', async () => {
    const c = chatWith([open('https://pathofwarriors.com'), open('https://www.poe2wiki.net/wiki/Path_of_Exile_2_Wiki'), { content: 'Opened it.' }]);
    const r = await c.run('open the poe2 wiki for me');
    if (r.status !== 'paused') throw new Error('should ask');
    expect(c.opened).toEqual([]);
    await resumeApproval(c.deps, r.approvalId, true, (e) => c.events.push(e));
    expect(c.opened).toEqual(['https://www.poe2wiki.net/wiki/Path_of_Exile_2_Wiki']);
    expect(c.said()).toMatch(/Opened it\.$/);
  });

  it('opens a site the user names, and is honest when that fails', async () => {
    const good = chatWith([open('https://poe2wiki.net'), { content: 'Opened it.' }]);
    await good.run('please pull up poe2wiki.net');
    expect(good.opened).toEqual(['https://poe2wiki.net']);
    expect(good.said()).toBe('Opened it.');

    const bad = chatWith([open('https://poe2wiki.net'), { content: 'Your site is open.' }], false);
    await bad.run('please pull up poe2wiki.net');
    expect(bad.said()).toMatch(/^I couldn't open that/);
  });
});
