import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answersAfterTool, pullModel, switchToDefault } from '../src/defaultModel.ts';

describe('replacing the default model', () => {
  let close = () => {};
  afterEach(() => close());

  const pull = async (status: number, ...lines: object[]) => {
    const server = createServer((_req, res) => res.writeHead(status).end(lines.map((l) => `${JSON.stringify(l)}\n`).join('')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => void server.close();
    const seen: number[] = [];
    await pullModel(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'new', (p) => seen.push(p));
    return seen;
  };

  it('follows the download to the end', async () => {
    const part = (digest: string, total: number, completed?: number) => ({ status: 'pulling', digest, total, completed });
    expect(await pull(200, { status: 'pulling manifest' }, part('a', 100), part('a', 100, 50), part('a', 100, 100), { status: 'success' })).toEqual([0, 50, 100]);
  });

  it('explains a download that fails', async () => {
    await expect(pull(200, { error: 'pull model manifest: 412: requires a newer version of Ollama' })).rejects.toThrow('Update the Ollama app');
    close();
    await expect(pull(500, { error: 'write: no space left on device' })).rejects.toThrow('disk space');
    close();
    await expect(pull(200, { status: 'pulling manifest' })).rejects.toThrow('stopped early');
  });

  const deps = (over = {}) => ({
    stillWanted: () => true,
    ready: async () => true,
    installed: async () => false,
    pull: vi.fn(async () => {}),
    works: vi.fn(async () => true),
    use: vi.fn(),
    ...over,
  });

  it('downloads, tests, then switches', async () => {
    const d = deps();
    expect(await switchToDefault(d)).toBe(true);
    expect(d.pull).toHaveBeenCalledOnce();
    expect(d.use).toHaveBeenCalledOnce();
    const there = deps({ installed: async () => true });
    await switchToDefault(there);
    expect(there.pull).not.toHaveBeenCalled();
  });

  it('changes nothing when the model is unusable, unreachable or no longer wanted', async () => {
    for (const over of [
      { ready: async () => false },
      { works: async () => false },
      { pull: async () => Promise.reject(new Error('offline')) },
    ]) {
      const d = deps(over);
      await expect(switchToDefault(d)).rejects.toThrow();
      expect(d.use).not.toHaveBeenCalled();
    }
    const chosen = deps({ stillWanted: () => false });
    expect(await switchToDefault(chosen)).toBe(false);
    expect(chosen.use).not.toHaveBeenCalled();
  });

  it('spots a model that says nothing after using a tool', async () => {
    const says = (...answers: string[]) => async () => ({ role: 'assistant' as const, content: answers.shift() ?? '' });
    expect(await answersAfterTool(says('It is 14:05.'))).toBe(true);
    expect(await answersAfterTool(says('', 'It is 14:05.'))).toBe(true);
    expect(await answersAfterTool(says('', '<think>hmm'))).toBe(false);
  });
});
