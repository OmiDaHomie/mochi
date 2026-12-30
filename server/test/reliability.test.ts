import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChat } from '../src/agent.ts';
import { addMessage, ensureThread, openDb, type StoredMessage } from '../src/db.ts';
import { ollamaChat } from '../src/ollama.ts';
import type { PlatformAdapter } from '../src/pc/platform.ts';
import { runPowerShell } from '../src/pc/psWorker.ts';
import { WindowsPlatformAdapter } from '../src/pc/windows.ts';

vi.mock('../src/pc/psWorker.ts', () => ({ runPowerShell: vi.fn() }));

const line = (o: object) => `${JSON.stringify(o)}\n`;
const word = (content: string) => line({ message: { role: 'assistant', content } });
const END = line({ done: true });

describe('when the AI model has a problem', () => {
  let close = () => {};
  afterEach(() => close());

  /** An Ollama that gives the next answer from the list to each question. */
  const ollama = async (...answers: Array<(res: ServerResponse) => void>) => {
    let asked = 0;
    const server = createServer((req, res) => {
      if (req.url === '/api/chat') answers[Math.min(asked++, answers.length - 1)](res);
      else res.end('{"models":[]}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => void server.close();
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: () => asked };
  };
  const ask = async (url: string, start = async (_url: string) => false) => {
    let shown = '';
    const reply = ollamaChat(url, 'tiny', start)({
      messages: [{ role: 'user', content: 'hi' }],
      tools: false,
      onToken: (t) => (shown += t),
    });
    return reply.then(
      (m) => ({ text: m.content, shown, error: '' }),
      (e: Error) => ({ text: '', shown, error: e.message }),
    );
  };
  const good = (res: ServerResponse) => res.end(word('Hello') + END);

  it('tries again when the model crashes before saying anything', async () => {
    const o = await ollama((res) => res.end(line({ error: 'model runner has unexpectedly stopped' })), good);
    expect(await ask(o.url)).toEqual({ text: 'Hello', shown: 'Hello', error: '' });
    expect(o.asked()).toBe(2);
  });

  it('says so, and does not repeat itself, when it crashes halfway', async () => {
    const o = await ollama((res) => res.end(word('Hel') + line({ error: 'model runner has unexpectedly stopped' })), good);
    expect(await ask(o.url)).toMatchObject({ shown: 'Hel', error: expect.stringContaining('stopped unexpectedly') });
    expect(o.asked()).toBe(1);
  });

  it('notices an answer that just breaks off', async () => {
    const o = await ollama((res) => res.end(word('Hel')));
    expect((await ask(o.url)).error).toContain('stopped unexpectedly');
  });

  it('explains a missing model and full memory without trying again', async () => {
    const missing = await ollama((res) => res.writeHead(404).end('{"error":"model \\"tiny\\" not found"}'));
    expect((await ask(missing.url)).error).toContain('ollama pull tiny');
    expect(missing.asked()).toBe(1);
    close();
    const full = await ollama((res) => res.writeHead(500).end('{"error":"model requires more system memory"}'));
    expect((await ask(full.url)).error).toContain('smaller model');
    expect(full.asked()).toBe(1);
  });

  describe('an empty answer', () => {
    const EMPTY = line({ message: { role: 'assistant', content: '', thinking: 'Hmm' } }) + line({ done: true, done_reason: 'length' });
    const talk = async (...bodies: string[]) => {
      const sent: Array<{ messages: StoredMessage[]; options: { num_predict: number } }> = [];
      const server = createServer(async (req, res) => {
        if (req.url !== '/api/chat') return void res.end('{"models":[]}');
        let raw = '';
        for await (const c of req) raw += c;
        sent.push(JSON.parse(raw));
        res.end(bodies[Math.min(sent.length, bodies.length) - 1]);
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      close = () => void server.close();
      const db = openDb(':memory:');
      const threadId = ensureThread(db, 'long', 'Long chat');
      for (let i = 0; i < 12; i++) addMessage(db, threadId, { role: i % 2 ? 'assistant' : 'user', content: `old ${i}` });
      let shown = '';
      const result = await runChat(
        { db, chat: ollamaChat(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'tiny') },
        { threadId, text: 'hello, how are you' },
        (e) => void (e.event === 'say' && (shown += e.data.text)),
      );
      return { sent, shown, saved: result.status === 'complete' ? result.reply.say : '' };
    };

    it('is asked for again, with less to read and more room', async () => {
      const t = await talk(EMPTY, word('All good.') + END);
      expect(t.shown).toBe('All good.');
      expect(t.sent).toHaveLength(2);
      expect(t.sent[1].messages.length).toBeLessThan(t.sent[0].messages.length);
      expect(t.sent[1].messages.at(-1)!.content).toContain('hello, how are you');
      expect(t.sent[1].options.num_predict).toBeGreaterThan(t.sent[0].options.num_predict);
    });

    it('is never blamed on the person, and unfinished thinking is not shown', async () => {
      const t = await talk(EMPTY, word('<think>Hmm, the user') + END);
      expect(t.sent).toHaveLength(2);
      expect(t.shown).toContain('empty answer twice');
      expect(t.saved).toBe(t.shown);
    });

    it('does not become "Done." after a web search', async () => {
      const search = line({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'fetch_webpage', arguments: { url: 'http://127.0.0.1/x' } } }] } }) + END;
      expect((await talk(search, EMPTY, word('Here it is.') + END)).shown).toBe('Here it is.');
    });
  });

  it('starts Ollama when it is not running, and says so in plain words when it cannot', async () => {
    const o = await ollama(good);
    const port = Number(new URL(o.url).port);
    close();
    const down = await ask(o.url);
    expect(down.error).toContain('Open Ollama');
    const back = createServer((req, res) => (req.url === '/api/chat' ? good(res) : res.end('{}')));
    const start = async () => new Promise<boolean>((r) => back.listen(port, '127.0.0.1', () => r(true)));
    expect((await ask(o.url, start)).text).toBe('Hello');
    back.close();
  });
});

describe('actions on the PC are checked', () => {
  const ps = vi.mocked(runPowerShell);
  const pc = new WindowsPlatformAdapter();

  it('says an app is in front only when it is', async () => {
    ps.mockResolvedValueOnce('4242').mockResolvedValueOnce('True');
    expect((await pc.focusApp('spotify')).message).toBe('Spotify is in front now.');
    ps.mockResolvedValueOnce('4242').mockResolvedValueOnce('False');
    await expect(pc.focusApp('spotify')).rejects.toThrow("didn't let me");
    ps.mockResolvedValueOnce('');
    await expect(pc.focusApp('spotify')).rejects.toThrow("doesn't have a window open");
  });

  it('says an app opened only when its window is there', async () => {
    ps.mockResolvedValueOnce('seen');
    expect((await pc.openApp('spotify')).message).toBe('Opened Spotify.');
    ps.mockResolvedValueOnce('unseen');
    expect((await pc.openApp('spotify')).message).toContain("can't see its window yet");
  });

  it.each([
    ['', "That didn't work. Spotify doesn't have a window open."],
    ['Spotify is focused.', "That didn't work. Spotify doesn't have a window open."],
    ["Spotify isn't open, so I couldn't switch to it.", "Spotify isn't open, so I couldn't switch to it."],
  ])('never claims a failed action worked (model says "%s")', async (says, expected) => {
    const script: StoredMessage[] = [
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'pc_focus_app', arguments: { name: 'spotify' } } }] },
      { role: 'assistant', content: says },
    ];
    const events: string[] = [];
    const result = await runChat(
      {
        db: openDb(':memory:'),
        chat: async (req) => {
          const m = script.shift()!;
          if (m.content) req.onToken?.(m.content);
          return m;
        },
        pcAdapter: {
          os: 'windows',
          focusApp: async () => {
            throw new Error("Spotify doesn't have a window open.");
          },
        } as unknown as PlatformAdapter,
        auditLogPath: join(mkdtempSync(join(tmpdir(), 'mochi-rel-')), 'actions.log'),
      },
      { text: 'could you get my music window up for me' },
      (e) => void (e.event === 'say' && events.push(e.data.text)),
    );
    expect(result.status === 'complete' && result.reply.say).toBe(expected);
    expect(events.join('')).toBe(expected);
  });
});
