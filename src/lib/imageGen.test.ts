import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateImage, parseImaginePrompt } from './imageGen';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseImaginePrompt', () => {
  it('parses /imagine and /img commands case-insensitively', () => {
    expect(parseImaginePrompt('/imagine Sunset over Kyoto temple')).toBe(
      'Sunset over Kyoto temple'
    );
    expect(parseImaginePrompt('  /IMG   pastel ocean waves  ')).toBe('pastel ocean waves');
  });

  it('returns null for normal text or empty commands', () => {
    expect(parseImaginePrompt('Hello Muse')).toBeNull();
    expect(parseImaginePrompt('/imagine   ')).toBeNull();
    expect(parseImaginePrompt('/image test')).toBeNull();
  });
});

describe('generateImage', () => {
  it('calls local Automatic1111 /sdapi/v1/txt2img and returns base64 PNG data URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ images: ['iVBORw0KGgoAAAANSUhEUg=='] }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await generateImage({
      endpoint: 'http://100.82.44.12:7860/',
      prompt: 'Kyoto temple at sunset',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://100.82.44.12:7860/sdapi/v1/txt2img',
      expect.objectContaining({ method: 'POST', mode: 'cors' })
    );
    expect(result.source).toBe('local');
    expect(result.url).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');
    expect(result.width).toBe(512);
    expect(result.height).toBe(512);
  });

  it('supports OpenAI-compatible /v1/images endpoints', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ b64_json: 'R0lGODlhAQABAAAAACw=' }] }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await generateImage({
      endpoint: 'http://100.82.44.12:8000/v1/images/generations',
      prompt: 'Pastel Tokyo skyline',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://100.82.44.12:8000/v1/images/generations',
      expect.objectContaining({ method: 'POST', mode: 'cors' })
    );
    expect(result.source).toBe('local');
    expect(result.url).toBe('data:image/png;base64,R0lGODlhAQABAAAAACw=');
  });

  it('falls back to a pastel SVG demo artwork when endpoint is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const result = await generateImage({
      endpoint: 'http://100.82.44.12:7860',
      prompt: 'Sunset over Kyoto temple with cherry blossoms',
    });

    expect(result.source).toBe('demo');
    expect(result.url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(result.url)).toContain('<svg');
    expect(result.prompt).toBe('Sunset over Kyoto temple with cherry blossoms');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(1);
  });
});
