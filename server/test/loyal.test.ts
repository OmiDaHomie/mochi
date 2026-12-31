import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error plain JavaScript, run by npm without a build step
import { downloadLarge } from '../../scripts/loyal.mjs';
import { createLoyal, type LoyalOptions } from '../src/loyal.ts';
import { openDb } from '../src/db.ts';
import { toOpenAiMessages } from '../src/ollama.ts';
import { createApp } from '../src/server.ts';

/** Stands in for llama-server: same flags, same endpoints. */
const FAKE_ENGINE = `
const http = require('http'), fs = require('fs');
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
fs.appendFileSync(arg('--log-file'), 'start\\n');
let ready = false; setTimeout(() => (ready = true), 500);
http.createServer(async (req, res) => {
  if (req.url === '/health') return res.writeHead(ready ? 200 : 503).end();
  if (req.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) return res.writeHead(401).end('no key');
  let raw = ''; for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  const log = (what) => fs.appendFileSync(arg('--log-file'), what + '\\n');
  const slotFile = () => arg('--slot-save-path') + '/' + body.filename;
  if (req.url === '/apply-template') return res.end(JSON.stringify({ prompt: '<tools><sys>' + body.messages[0].content + '<user>' }));
  if (req.url === '/completion') { log('read ' + body.prompt); return res.end('{}'); }
  if (req.url.endsWith('action=save')) { log('saved'); fs.writeFileSync(slotFile(), 'state'); return res.end('{}'); }
  if (req.url.endsWith('action=restore')) {
    if (fs.readFileSync(slotFile(), 'utf8') !== 'state') return res.writeHead(400).end('bad file');
    log('restored'); return res.end('{}');
  }
  if (body.messages.at(-1).content === 'crash') process.exit(3);
  const message = body.tools
    ? { content: '', tool_calls: [{ function: { name: 'remember', arguments: '{"key":"diet"}' } }] }
    : { content: body.messages.at(-1).content };
  res.end(JSON.stringify({ choices: [{ message }] }));
}).listen(Number(arg('--port')), arg('--host'));
`;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(engineSource = FAKE_ENGINE, opts: Partial<LoyalOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-loyal-'));
  const script = join(dir, 'engine.cjs');
  const model = join(dir, 'model.gguf');
  const logFile = join(dir, 'engine.log');
  writeFileSync(script, engineSource);
  writeFileSync(model, '');
  const loyal = createLoyal({ engine: process.execPath, prefixArgs: [script], model, logFile, warmDir: join(dir, 'warm'), ...opts });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }), loyal.stop);
  const log = () => readFileSync(logFile, 'utf8').trim().split('\n');
  return { loyal, dir, log, starts: () => log().filter((l) => l === 'start').length };
}
const say = (content: string, tools = false) => ({ messages: [{ role: 'user' as const, content }], tools });

describe('Loyal 6GB engine', () => {
  it('is stopped and deleted when it is removed', async () => {
    const { loyal, dir } = setup();
    await loyal.chat(say('hi'));
    expect((await loyal.status()).modelInstalled).toBe(true);
    await loyal.remove();
    expect(existsSync(dir)).toBe(false);
    expect((await loyal.status()).modelInstalled).toBe(false);
  });

  it('waits until the model is loaded, and starts once for messages that arrive together', async () => {
    const { loyal, starts } = setup();
    const replies = await Promise.all([loyal.chat(say('one')), loyal.chat(say('two'))]);
    expect(replies.map((r) => r.content)).toEqual(['one', 'two']);
    expect(starts()).toBe(1);
  });

  it('returns tool calls and keeps the engine behind a key', async () => {
    const { loyal } = setup();
    expect((await loyal.chat(say('remember this', true))).tool_calls).toEqual([
      { function: { name: 'remember', arguments: { key: 'diet' } } },
    ]);
    const { baseUrl } = loyal.endpoint();
    expect(baseUrl).toContain('127.0.0.1');
    expect((await fetch(`${baseUrl}/chat/completions`, { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('reads the rules once, then restores them from disk', async () => {
    const { loyal, log, dir } = setup(FAKE_ENGINE, { rules: 'Be kind and brief.' });
    const warmDir = join(dir, 'warm');
    mkdirSync(warmDir);
    writeFileSync(join(warmDir, 'warm-0000000000000000.bin'), 'outdated');
    writeFileSync(join(warmDir, 'notes.txt'), 'not ours');

    await loyal.warm();
    // Stops before the last word, whose token could change with what follows.
    expect(log()).toEqual(['start', 'read <tools><sys>Be kind and', 'saved']);
    const files = readdirSync(warmDir);
    expect(files).toHaveLength(2);
    expect(files).toContain('notes.txt');
    loyal.stop();
    expect((await loyal.chat(say('hi'))).content).toBe('hi');
    expect(log().slice(3)).toEqual(['start', 'restored']);

    // A damaged file is read again and replaced.
    loyal.stop();
    writeFileSync(join(warmDir, files.find((f) => f.startsWith('warm-'))!), 'damaged');
    expect((await loyal.chat(say('hi'))).content).toBe('hi');
    expect(log().slice(5)).toEqual(['start', 'read <tools><sys>Be kind and', 'saved']);
  });

  it('still answers when the state cannot be saved', async () => {
    const { loyal } = setup(FAKE_ENGINE.replace("'/apply-template'", "'/gone'"), { rules: 'Be kind.' });
    expect((await loyal.chat(say('hi'))).content).toBe('hi');
  });

  it('stops when idle, says when it has to wake up, and reports the loading time', async () => {
    const { loyal, starts } = setup(FAKE_ENGINE, { idleSeconds: 0.3 });
    let waking = 0;
    let loadMs = 0;
    const ask = () => loyal.chat({ ...say('hi'), onWaking: () => waking++, onStats: (s) => (loadMs += s.loadMs ?? 0) });
    await loyal.warm();
    await ask();
    expect(waking).toBe(0);
    await new Promise((r) => setTimeout(r, 700));
    await ask();
    expect([waking, starts()]).toEqual([1, 2]);
    expect(loadMs).toBeGreaterThan(0);
  });

  it('starts again after a crash', async () => {
    const { loyal, starts } = setup();
    await expect(loyal.chat(say('crash'))).rejects.toThrow();
    await expect.poll(() => loyal.chat(say('back')).then((m) => m.content, () => ''), { timeout: 8000 }).toBe('back');
    expect(starts()).toBe(2);
  });

  it('explains a failed start and a missing install', async () => {
    await expect(setup('process.exit(9)').loyal.chat(say('hi'))).rejects.toThrow(/could not start.*code 9/);
    const missing = createLoyal({ engine: '/nope', model: '/nope' });
    expect(await missing.status()).toMatchObject({ reachable: false, error: expect.stringContaining('npm.cmd run loyal') });
    await expect(missing.chat(say('hi'))).rejects.toThrow('not installed');
  });
});

it('is listed with its size, in the same shape as the Ollama models', async () => {
  const app = createApp(
    { db: openDb(':memory:'), chat: async () => ({ role: 'assistant', content: '' }) },
    {
      deviceToken: 'test-token',
      corsOrigin: '*',
      ollamaUrl: 'http://127.0.0.1:9',
      model: 'qwen3:8b',
      loyalStatus: async () => ({ reachable: true, modelInstalled: true }),
    },
  );
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  cleanups.push(() => void app.close());
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/models`;
  const { models } = await (await fetch(url, { headers: { Authorization: 'Bearer test-token' } })).json();
  expect(models).toEqual([{ name: 'loyal-6gb', sizeBytes: expect.any(Number) }]);
});

it('links tool results to the calls they answer', () => {
  const call = (name: string) => ({ function: { name, arguments: {} } });
  const out = toOpenAiMessages([
    { role: 'assistant', content: '', tool_calls: [call('a'), call('b')] },
    { role: 'tool', content: '1', tool_name: 'a' },
    { role: 'tool', content: '2', tool_name: 'b' },
    { role: 'assistant', content: '', tool_calls: [call('c')] },
    { role: 'tool', content: '3', tool_name: 'c' },
  ]);
  const ids = (m: Record<string, unknown>) => (m.tool_calls as Array<{ id: string }>).map((c) => c.id);
  expect(out[1].tool_call_id).toBe(ids(out[0])[0]);
  expect(out[2].tool_call_id).toBe(ids(out[0])[1]);
  expect(out[4].tool_call_id).toBe(ids(out[3])[0]);
  expect(new Set([...ids(out[0]), ...ids(out[3])]).size).toBe(3);
});

it('npm run loyal -- --off restores the previous model and leaves other settings alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'mochi-loyal-env-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'server'));
  const script = join(root, 'scripts', 'loyal.mjs');
  copyFileSync(resolve(import.meta.dirname, '..', '..', 'scripts', 'loyal.mjs'), script);
  const envFile = join(root, 'server', '.env');
  const off = () => execFileSync(process.execPath, [script, '--off'], { encoding: 'utf8' });

  writeFileSync(envFile, 'MODEL=loyal-6gb\nPORT=9000\n# MODEL_BEFORE_LOYAL=gemma4:12b\n');
  expect(off()).toContain('gemma4:12b');
  expect(readFileSync(envFile, 'utf8')).toBe('MODEL=gemma4:12b\nPORT=9000\n');
  off();
  expect(readFileSync(envFile, 'utf8')).toBe('MODEL=gemma4:12b\nPORT=9000\n');
});

it('downloads in pieces and continues after a stop', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-loyal-dl-'));
  const data = Buffer.alloc(100 * 1024 * 1024 + 7, 'mochi'); // four pieces, the last one short
  let mode: 'down' | 'ok' = 'down';
  const served: number[] = [];
  const server = createServer((req, res) => {
    const [start, end] = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')!.slice(1).map(Number);
    if (mode === 'down' && start > 0) return void res.writeHead(404).end();
    served.push(start);
    res.writeHead(206).end(data.subarray(start, end + 1));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => void server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const file = join(dir, 'model.gguf');
  const hash = createHash('sha256').update(data).digest('hex');
  await expect(downloadLarge(url, file, hash, data.length, 1)).rejects.toThrow('Run this again');
  expect(served).toEqual([0]);
  mode = 'ok';
  await downloadLarge(url, file, hash, data.length, 1);
  expect(served.filter((s) => s === 0)).toHaveLength(1); // the finished piece was not fetched again
  expect(readFileSync(file).equals(data)).toBe(true);
  await expect(downloadLarge(url, join(dir, 'other'), 'wrong', data.length, 1)).rejects.toThrow('damaged');
});
