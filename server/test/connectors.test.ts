import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db.ts';
import { isGmailConfigured, listRecentEmails, readEmail } from '../src/gmail.ts';
import type { ChatFn } from '../src/ollama.ts';
import { isKillSwitchActive, resetKillSwitch } from '../src/pc/safety.ts';
import { handleTelegramUpdate, isTelegramConfigured, startTelegramPolling } from '../src/telegram.ts';

const tempDirs: string[] = [];

function makeOAuthFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-gmail-test-'));
  tempDirs.push(dir);
  const credentialsPath = join(dir, 'credentials.json');
  const tokenPath = join(dir, 'token.json');
  writeFileSync(credentialsPath, JSON.stringify({ installed: { client_id: 'cid', client_secret: 'csec' } }), 'utf8');
  writeFileSync(
    tokenPath,
    JSON.stringify({ access_token: 'tok-123', refresh_token: 'ref-1', expiry_date: Date.now() + 3600_000 }),
    'utf8',
  );
  return { GOOGLE_CREDENTIALS_PATH: credentialsPath, GOOGLE_TOKEN_PATH: tokenPath };
}

afterEach(() => {
  resetKillSwitch();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('gmail connector', () => {
  it('degrades cleanly when unconfigured', async () => {
    const env = {
      GOOGLE_CREDENTIALS_PATH: '/nonexistent/credentials.json',
      GOOGLE_TOKEN_PATH: '/nonexistent/token.json',
    };
    expect(isGmailConfigured(env)).toBe(false);
    expect(await listRecentEmails(5, '', fetch, env)).toEqual({ configured: false, emails: [] });
    expect(await readEmail('m1', fetch, env)).toEqual({ configured: false });
  });

  it('lists recent emails and reads decoded email body with mocked fetch', async () => {
    const env = makeOAuthFiles();
    expect(isGmailConfigured(env)).toBe(true);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [{ id: 'm1' }] }), { status: 200 });
      }
      if (url.includes('/messages/m1?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'm1',
            snippet: 'Hey, lunch tomorrow?',
            payload: {
              headers: [
                { name: 'From', value: 'Sam <sam@example.com>' },
                { name: 'Subject', value: 'Lunch' },
                { name: 'Date', value: 'Thu, 17 Dec 2026 09:00:00 +0000' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/messages/m1?format=full')) {
        const encoded = Buffer.from('Want to grab ramen at 12:30?', 'utf8').toString('base64url');
        return new Response(
          JSON.stringify({
            id: 'm1',
            snippet: 'Hey, lunch tomorrow?',
            payload: {
              headers: [
                { name: 'From', value: 'Sam <sam@example.com>' },
                { name: 'Subject', value: 'Lunch' },
                { name: 'Date', value: 'Thu, 17 Dec 2026 09:00:00 +0000' },
              ],
              mimeType: 'text/plain',
              body: { data: encoded },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const listRes = await listRecentEmails(5, 'lunch', mockFetch, env);
    expect(listRes.configured).toBe(true);
    expect(listRes.emails).toEqual([
      {
        id: 'm1',
        from: 'Sam <sam@example.com>',
        subject: 'Lunch',
        snippet: 'Hey, lunch tomorrow?',
        date: 'Thu, 17 Dec 2026 09:00:00 +0000',
      },
    ]);

    const readRes = await readEmail('m1', mockFetch, env);
    expect(readRes.configured).toBe(true);
    expect(readRes.email?.body).toBe('Want to grab ramen at 12:30?');
  });
});

describe('telegram connector', () => {
  it('rejects unauthorized chat IDs without calling chat or sendMessage', async () => {
    const db = openDb(':memory:');
    let chatCalled = false;
    const chat: ChatFn = async () => {
      chatCalled = true;
      return { role: 'assistant', content: JSON.stringify({ say: 'hi', cards: [], chips: [] }) };
    };
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    };

    const res = await handleTelegramUpdate(
      { update_id: 1, message: { chat: { id: 999999 }, text: 'hello' } },
      {
        db,
        chat,
        fetchFn: mockFetch,
        env: { TELEGRAM_BOT_TOKEN: 'bot-tok', TELEGRAM_ALLOWED_CHAT_ID: '12345' },
      },
    );

    expect(res).toEqual({ handled: false, action: 'ignored', reason: 'unauthorized chat_id' });
    expect(chatCalled).toBe(false);
    expect(fetchCalled).toBe(false);
  });

  it('replies to allowed chat ID via runChat and Telegram sendMessage', async () => {
    const db = openDb(':memory:');
    const chat: ChatFn = async () => ({
      role: 'assistant',
      content: JSON.stringify({ say: 'Your schedule looks clear today.', cards: [], chips: [] }),
    });
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      sent.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response('{"ok":true}', { status: 200 });
    };

    const res = await handleTelegramUpdate(
      { update_id: 2, message: { chat: { id: 12345 }, text: 'How is my day?' } },
      {
        db,
        chat,
        fetchFn: mockFetch,
        env: { TELEGRAM_BOT_TOKEN: 'bot-tok', TELEGRAM_ALLOWED_CHAT_ID: '12345' },
      },
    );

    expect(res).toEqual({ handled: true, action: 'replied' });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://api.telegram.org/botbot-tok/sendMessage');
    expect(sent[0].body).toEqual({
      chat_id: 12345,
      text: 'Your schedule looks clear today.',
    });
  });

  it('triggers global kill switch on /kill from allowed chat ID and no-ops polling when unconfigured', async () => {
    expect(isTelegramConfigured({})).toBe(false);
    const db = openDb(':memory:');
    const chat: ChatFn = async () => ({ role: 'assistant', content: '{}' });
    const stop = startTelegramPolling({ db, chat, env: {} });
    stop();

    const sent: string[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      if (body.text) sent.push(body.text);
      return new Response('{"ok":true}', { status: 200 });
    };

    expect(isKillSwitchActive()).toBe(false);
    const res = await handleTelegramUpdate(
      { update_id: 3, message: { chat: { id: '12345' }, text: '/kill' } },
      {
        db,
        chat,
        fetchFn: mockFetch,
        env: { TELEGRAM_BOT_TOKEN: 'bot-tok', TELEGRAM_ALLOWED_CHAT_ID: '12345' },
      },
    );

    expect(res).toEqual({ handled: true, action: 'killed' });
    expect(isKillSwitchActive()).toBe(true);
    expect(sent[0]).toContain('Kill switch activated');
  });
});
