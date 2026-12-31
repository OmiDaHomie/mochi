import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createModelStore, modelName } from '../src/modelStore.ts';

describe('model names', () => {
  it.each([
    ['qwen3.5:9b', 'qwen3.5:9b'],
    [' ollama pull gemma4:12b ', 'gemma4:12b'],
    ['ollama run user/model', 'user/model'],
    ['https://ollama.com/library/qwen3.5', 'qwen3.5'],
    ['https://ollama.com/user/model:7b', 'user/model:7b'],
    ['https://huggingface.co/user/model-GGUF', 'hf.co/user/model-GGUF'],
    ['hf.co/user/model-GGUF:Q4_K_M', 'hf.co/user/model-GGUF:Q4_K_M'],
  ])('reads "%s"', (typed, name) => expect(modelName(typed)).toBe(name));

  it.each(['', 'two words', '../../etc', 'evil.example/user/model', 'gemma4:31b-cloud', 'kimi:cloud', 'a'.repeat(201)])('refuses "%s"', (typed) => {
    expect(() => modelName(typed)).toThrow();
  });
});

describe('adding and removing models', () => {
  let close = () => {};
  afterEach(() => close());

  const setup = async (answer: (req: IncomingMessage, res: ServerResponse, body: { model?: string }) => void, over = {}) => {
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      answer(req, res, JSON.parse(raw || '{}'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => {
      server.closeAllConnections();
      server.close();
    };
    return createModelStore({
      ollamaUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ready: async () => true,
      current: () => 'mine',
      ...over,
    });
  };
  const ended = (store: ReturnType<typeof createModelStore>) => vi.waitFor(() => expect(store.state().notice).toBeDefined());

  it('adds one, and says when it cannot use tools', async () => {
    let capabilities = ['tools'];
    const store = await setup((req, res) => res.end(req.url === '/api/pull' ? '{"status":"success"}\n' : JSON.stringify({ capabilities })));
    await store.add('new:1b');
    await ended(store);
    expect(store.state()).toMatchObject({ download: undefined, notice: { ok: true } });
    capabilities = ['completion'];
    await store.add('old:1b');
    await ended(store);
    expect(store.state().notice).toMatchObject({ ok: false, message: expect.stringContaining("can't use tools") });
  });

  it('explains a name that does not exist', async () => {
    const store = await setup((_req, res) => res.end('{"error":"pull model manifest: file does not exist"}\n'));
    await store.add('typo:1b');
    await ended(store);
    expect(store.state().notice?.message).toContain('no model with that name');
  });

  it('does one download at a time, and can cancel it but not its own', async () => {
    const store = await setup((_req, res) => void res.write('{"status":"pulling","digest":"a","total":10,"completed":5}\n'));
    await store.add('big:70b');
    await vi.waitFor(() => expect(store.state().download).toEqual({ name: 'big:70b', percent: 50, automatic: false }));
    await expect(store.add('other:1b')).rejects.toThrow('still downloading');
    store.cancel();
    await ended(store);
    expect(store.state()).toEqual({ download: undefined, notice: { ok: true, message: 'Download cancelled.' } });

    const own = store.getAutomatically('default:9b').catch(() => {});
    expect(() => store.cancel()).toThrow();
    close();
    await own;
  });

  it('removes any model but the one in use', async () => {
    const deleted: Array<string | undefined> = [];
    const special = vi.fn();
    const store = await setup((req, res, body) => (deleted.push(`${req.method} ${body.model}`), res.end()), { special: { 'loyal-6gb': special } });
    await store.remove('other');
    await store.remove('loyal-6gb');
    await expect(store.remove('mine')).rejects.toThrow('Pick another one first');
    expect(deleted).toEqual(['DELETE other']);
    expect(special).toHaveBeenCalledOnce();
  });
});
