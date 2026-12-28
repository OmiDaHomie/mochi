import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Card } from './cardProtocol';
import {
  checkServerHealth,
  parseSseBlock,
  respondToApproval,
  streamAgentChat,
} from './agentClient';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('parseSseBlock', () => {
  it('parses event and JSON data lines cleanly', () => {
    const parsed = parseSseBlock('event: say\ndata: {"text":"Hello from Mochi"}');
    expect(parsed).toEqual({ event: 'say', data: { text: 'Hello from Mochi' } });
  });

  it('returns null for comment-only or empty blocks', () => {
    expect(parseSseBlock(': keep-alive')).toBeNull();
    expect(parseSseBlock('')).toBeNull();
  });
});

describe('model status', () => {
  it('says when the model is waking up and when it is done', async () => {
    const stream = makeSseStream([
      'event: status\ndata: {"state":"waking"}\n\nevent: status\ndata: {"state":"thinking"}\n\n',
      'event: say\ndata: {"text":"Hi"}\n\nevent: done\ndata: {"threadId":"t","status":"complete"}\n\n',
    ]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream)));
    const waking: boolean[] = [];
    await streamAgentChat({
      url: 'http://127.0.0.1:8787',
      token: 't',
      text: 'hi',
      onSay: () => {},
      onCard: () => {},
      onChips: () => {},
      onWaking: (w) => waking.push(w),
    });
    vi.unstubAllGlobals();
    expect(waking).toEqual([true, false]);
  });
});

describe('checkServerHealth', () => {
  it('sends Bearer token header and parses health response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ok: true, model: 'muse-glimmer:30b', ollama: { ok: true } }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await checkServerHealth('http://100.64.0.12:8787/', 'secret-tok');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://100.64.0.12:8787/health',
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer secret-tok' },
      })
    );
    expect(res).toEqual({ ok: true, model: 'muse-glimmer:30b', ollamaOk: true });
  });
});

describe('streamAgentChat', () => {
  it('streams say, card, chips, and done events with bearer auth', async () => {
    const sse = makeSseStream([
      'event: say\ndata: {"text":"I found a calm cafe."}\n\n',
      'event: card\ndata: {"type":"summary","title":"Cafe","rows":[{"label":"Walk","value":"5 min"}]}\n\n',
      'event: chips\ndata: {"chips":["Save to Notebook","Get directions"]}\n\n',
      'event: done\ndata: {"threadId":"thr-1","status":"complete"}\n\n',
    ]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(sse, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const says: string[] = [];
    const cards: Card[] = [];
    let chips: string[] = [];

    const res = await streamAgentChat({
      url: 'http://100.64.0.12:8787',
      token: 'dev-token-123',
      text: 'Find a quiet cafe',
      onSay: (d) => says.push(d),
      onCard: (c) => cards.push(c),
      onChips: (ch) => {
        chips = ch;
      },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer dev-token-123');
    expect(says).toEqual(['I found a calm cafe.']);
    expect(cards).toHaveLength(1);
    expect(chips).toEqual(['Save to Notebook', 'Get directions']);
    expect(res).toEqual({ threadId: 'thr-1', status: 'done', approvalId: undefined });
  });
});

describe('respondToApproval', () => {
  it('posts approval decision and streams resumed agent events', async () => {
    const sse = makeSseStream([
      'event: say\ndata: {"text":"Booked your table for 7:30 PM."}\n\n',
      'event: done\ndata: {"threadId":"thr-1","status":"complete"}\n\n',
    ]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(sse, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const says: string[] = [];
    const res = await respondToApproval({
      url: 'http://100.64.0.12:8787',
      token: 'dev-token-123',
      approvalId: 'appr-42',
      approve: true,
      onSay: (d) => says.push(d),
      onCard: () => {},
      onChips: () => {},
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://100.64.0.12:8787/approvals/appr-42',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer dev-token-123',
        },
        body: JSON.stringify({ approve: true }),
      })
    );
    expect(says).toEqual(['Booked your table for 7:30 PM.']);
    expect(res).toEqual({ status: 'done', approvalId: undefined });
  });
});
