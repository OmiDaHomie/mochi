import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMuseReply, parseMuseReply } from './cardProtocol';
import {
  fetchModels,
  parseOllamaNdjsonLine,
  streamChat,
  testConnection,
} from './ollama';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseOllamaNdjsonLine', () => {
  it('parses streaming chat delta lines', () => {
    const line = JSON.stringify({
      model: 'muse-glimmer:30b',
      message: { role: 'assistant', content: 'Hello ' },
      done: false,
    });
    expect(parseOllamaNdjsonLine(line)).toEqual({
      content: 'Hello ',
      done: false,
      evalCount: undefined,
      evalDuration: undefined,
    });
  });

  it('parses final done line with eval metrics', () => {
    const line = JSON.stringify({
      message: { role: 'assistant', content: '' },
      done: true,
      eval_count: 84,
      eval_duration: 2_000_000_000,
    });
    expect(parseOllamaNdjsonLine(line)).toEqual({
      content: '',
      done: true,
      evalCount: 84,
      evalDuration: 2_000_000_000,
    });
  });

  it('returns null for blank or malformed lines', () => {
    expect(parseOllamaNdjsonLine('')).toBeNull();
    expect(parseOllamaNdjsonLine('   ')).toBeNull();
    expect(parseOllamaNdjsonLine('{not-json')).toBeNull();
  });
});

describe('testConnection', () => {
  it('returns ok, pingMs, and normalized version on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ version: '0.5.1' }), { status: 200 })
      )
    );

    const res = await testConnection('http://100.82.44.12:11434/');
    expect(res.ok).toBe(true);
    expect(res.version).toBe('v0.5.1');
    expect(res.pingMs).toBeGreaterThanOrEqual(1);
  });

  it('returns ok: false with error message when host is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Failed to fetch')));

    const res = await testConnection('http://100.82.44.12:11434');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Failed to fetch');
  });
});

describe('fetchModels', () => {
  it('parses Ollama /api/tags into OllamaModel[] with parameter size and VRAM', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            models: [
              {
                name: 'muse-glimmer:30b',
                size: 20_830_591_385,
                details: { parameter_size: '30B' },
              },
              {
                name: 'llama3.2:3b',
                size: 2_147_483_648,
              },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const models = await fetchModels('100.82.44.12:11434');
    expect(models).toEqual([
      {
        name: 'muse-glimmer:30b',
        parameterSize: '30B',
        vramGb: 19.4,
        sizeBytes: 20_830_591_385,
      },
      {
        name: 'llama3.2:3b',
        parameterSize: '3B',
        vramGb: 2,
        sizeBytes: 2_147_483_648,
      },
    ]);
  });
});

describe('streamChat', () => {
  it('streams NDJSON chunks and computes final tokensPerSec from eval metrics', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            JSON.stringify({ message: { content: 'Kyoto ' }, done: false }) + '\n'
          )
        );
        controller.enqueue(
          encoder.encode(
            JSON.stringify({ message: { content: 'in autumn.' }, done: false }) +
              '\n' +
              JSON.stringify({
                message: { content: '' },
                done: true,
                eval_count: 84,
                eval_duration: 2_000_000_000,
              }) +
              '\n'
          )
        );
        controller.close();
      },
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));

    const deltas: string[] = [];
    const result = await streamChat({
      host: 'http://100.82.44.12:11434',
      model: 'muse-glimmer:30b',
      messages: [{ role: 'user', content: 'Plan Kyoto' }],
      stream: true,
      onToken: (delta) => deltas.push(delta),
    });

    expect(result.fallbackUsed).toBe(false);
    expect(result.content).toBe('Kyoto in autumn.');
    expect(result.tokensPerSec).toBe(42);
    expect(deltas).toEqual(['Kyoto ', 'in autumn.']);
  });

  it('falls back gracefully to a local demo stream when Ollama is offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    let streamed = '';
    const result = await streamChat({
      host: 'http://100.82.44.12:11434',
      model: 'muse-glimmer:30b',
      messages: [{ role: 'user', content: 'Plan a Kyoto itinerary' }],
      stream: true,
      onToken: (delta) => {
        streamed += delta;
      },
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.content.length).toBeGreaterThan(20);
    expect(result.content).toBe(streamed);
    expect(result.tokensPerSec).toBeGreaterThan(0);
  });

  it('sends format: json when requested and returns valid MuseReply JSON on offline fallback', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await streamChat({
      host: 'http://100.82.44.12:11434',
      model: 'muse-glimmer:30b',
      messages: [{ role: 'user', content: 'Plan a quiet Saturday in Lisbon' }],
      stream: true,
      format: 'json',
      onToken: () => {},
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).format).toBe('json');
    expect(result.fallbackUsed).toBe(true);

    const parsed = parseMuseReply(result.content);
    expect(isMuseReply(parsed)).toBe(true);
    expect(parsed.cards.length).toBeGreaterThanOrEqual(1);
    expect(parsed.chips.length).toBeGreaterThanOrEqual(2);
  });
});
