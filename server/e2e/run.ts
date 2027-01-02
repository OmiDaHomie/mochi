/**
 * Clicks through the built app in Chrome, against the real server and a stand-in for the model.
 * Run `npm run build` first, then `npm run e2e`. CHROME_PATH picks another Chrome.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

const TOKEN = 'e2e-token-0123456789';
const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
const dir = mkdtempSync(join(tmpdir(), 'mochi-e2e-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// ---- the stand-in model, which speaks Ollama's protocol
let storyCut = false;
let ollamaDown = false;
const installedModels = [{ name: 'first:8b', size: 5e9 }, { name: 'second:4b', size: 3e9 }];
const modelsUsed: string[] = [];
const model = createServer(async (req, res) => {
  if (req.method === 'GET') {
    if (ollamaDown) return void res.writeHead(503).end();
    res.end(JSON.stringify({ version: '0.0.0', models: installedModels }));
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw) as { model: string; messages?: Array<{ role: string; content: string }> };
  if (req.url === '/api/pull') {
    for (let completed = 1; completed <= 4; completed++) {
      res.write(`${JSON.stringify({ status: 'pulling', digest: 'a', total: 4, completed })}\n`);
      await new Promise((r) => setTimeout(r, 300));
    }
    installedModels.push({ name: body.model, size: 2e9 });
    return void res.end(`${JSON.stringify({ status: 'success' })}\n`);
  }
  if (req.url === '/api/delete') installedModels.splice(installedModels.findIndex((m) => m.name === body.model), 1);
  if (!body.messages) return void res.end('{}'); // unloading or deleting a model
  modelsUsed.push(body.model);
  const line = (message: Record<string, unknown>, done = false) => res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', ...message }, done })}\n`);
  const say = (...parts: string[]) => {
    for (const p of parts) line({ content: p });
    line({}, true);
    res.end();
  };
  const last = body.messages.at(-1)!;
  const asked = body.messages.filter((m) => m.role === 'user').at(-1)!.content;
  const call = (name: string, args: Record<string, unknown>) => {
    line({ tool_calls: [{ function: { name, arguments: args } }] }, true);
    res.end();
  };
  if (last.role === 'tool') return say('That is ', 'done.');
  if (asked.includes('dentist')) return call('add_task', { title: 'Call the dentist', due: 'tomorrow' });
  if (asked.includes('note to Sam')) return call('request_approval', { action: 'Send a note', detail: 'Dear Sam, see you at six.' });
  if (asked.includes('two lines')) return say('First.', '\n\n', 'Second.');
  if (asked.includes('crash')) {
    line({ content: 'It starts well' });
    res.write(`${JSON.stringify({ error: 'model runner has unexpectedly stopped' })}\n`);
    return void res.end();
  }
  if (asked.includes('story')) {
    const timer = setInterval(() => line({ content: 'and then ' }), 50);
    res.on('close', () => {
      clearInterval(timer);
      storyCut = true;
    });
    return;
  }
  say('Hello there.');
});
await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));

/** Stands in for the recorder, which needs a microphone. Writes down what it was told to do. */
const recorder = join(dir, 'recorder');
const recorderLog = join(dir, 'recorder.log');
writeFileSync(
  recorder,
  `#!${process.execPath}
const { appendFileSync } = require('node:fs');
console.log('MOCHI_READY');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  appendFileSync(${JSON.stringify(recorderLog)}, line + ' ');
  if (line === 'start') console.log('MOCHI_RECORDING');
  if (line === 'stop') console.log('MOCHI_JSON:' + JSON.stringify({ ok: true, text: 'Say two lines please' }));
});
`,
  { mode: 0o755 },
);

let server: ChildProcess | undefined;
async function startServer() {
  server = spawn(process.execPath, [resolve(import.meta.dirname, '../node_modules/tsx/dist/cli.mjs'), 'src/main.ts'], {
    cwd: resolve(import.meta.dirname, '..'),
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      PORT: String(PORT),
      BIND: '127.0.0.1',
      DEVICE_TOKEN: TOKEN,
      DB_PATH: join(dir, 'e2e.db'),
      SETTINGS_PATH: join(dir, 'settings.json'),
      OLLAMA_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
      MODEL: 'first:8b',
      MORNING_BRIEFING: '0',
      VOICE_PREWARM: '0',
      PYTHON: recorder,
      NTFY_TOPIC: '',
      TELEGRAM_BOT_TOKEN: '',
      TLS_CERT: '',
      TLS_KEY: '',
    },
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${BASE}/health`, { headers }).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The server did not start.');
}
const stopServer = () =>
  new Promise<void>((r) => {
    if (!server) return r();
    server.once('exit', () => r());
    server.kill();
    server = undefined;
  });
const post = (path: string, body: unknown = {}) => fetch(BASE + path, { method: 'POST', headers, body: JSON.stringify(body) });

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
);
const errors: string[] = [];
/** A browser with nothing saved in it, like another device. */
async function open(): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/#token=${TOKEN}`);
  return page;
}
const send = async (page: Page, text: string) => {
  await page.getByLabel('Message Mochi').fill(text);
  await page.getByLabel('Send').click();
};
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).first().click();

let failed = false;
async function step(name: string, run: () => Promise<void>) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split('\n').slice(0, 6).join('\n      ')}`);
    await page.screenshot({ path: join(tmpdir(), `mochi-e2e-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
  }
}

await startServer();
const page = await open();

await step('a task made in chat is on the Tasks screen, under tomorrow', async () => {
  await send(page, 'Remind me about the dentist, as a task');
  await page.getByText('That is done.').waitFor();
  await tab(page, 'Tasks');
  await page.locator('section', { hasText: 'Tomorrow' }).getByText('Call the dentist').first().waitFor();
  await tab(page, 'Chat');
});

await step('line breaks are kept', async () => {
  await send(page, 'Answer in two lines');
  await page.getByText('Second.').waitFor();
  assert.equal(await page.getByText('Second.').textContent(), 'First.\n\nSecond.');
});

await step('Stop ends the work on the PC', async () => {
  await send(page, 'Tell me a story');
  await page.getByText('and then and then').waitFor();
  await page.getByLabel('Stop this reply').click();
  await page.getByLabel('Stop this reply').waitFor({ state: 'detached' });
  for (let i = 0; i < 40 && !storyCut; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(storyCut, 'the model was still writing two seconds after Stop');
});

await step('a question shows the exact text and is still there after a reload', async () => {
  await send(page, 'Please send a note to Sam');
  await page.getByText('Dear Sam, see you at six.').waitFor();
  await page.reload();
  await page.getByText('Dear Sam, see you at six.').waitFor();
  await page.getByRole('button', { name: 'Yes, go ahead' }).click();
  await page.getByText('You said yes: Send a note').waitFor();
  await tab(page, 'Tasks');
  await tab(page, 'Chat');
  await page.getByText('You said yes: Send a note').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Yes, go ahead' }).count(), 0);
});

await step('a photo is there on another device', async () => {
  await tab(page, 'New chat');
  await page.locator('input[type=file]').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
  await send(page, 'What is in my holiday photo?');
  await page.getByText('Hello there.').waitFor();
  const other = await open();
  await other.locator('img[alt=Attached][src^="data:image/png"]').waitFor();
  // The older chat is in the list too, and opens.
  await other.getByRole('button', { name: /Remind me about the dentist/ }).first().click();
  await other.getByText('Second.').waitFor();
  await other.context().close();
});

await step('the emergency stop shows up everywhere, and only Resume lifts it', async () => {
  await post('/pc/kill');
  await page.getByRole('button', { name: 'Resume' }).waitFor();
  assert.equal((await post('/pc/live/toggle', { active: true })).status, 409);
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  assert.equal((await (await fetch(`${BASE}/health`, { headers })).json()).killSwitchActive, false);
});

await step('the model picked in Settings is the one that answers', async () => {
  // The list appears by itself once Ollama answers, however late that is.
  ollamaDown = true;
  await tab(page, 'Settings');
  await page.getByRole('button', { name: /^Model/ }).click();
  await page.getByText('Waiting for Ollama').waitFor();
  ollamaDown = false;
  await page.getByRole('radio', { name: /second:4b/ }).click();
  await page.locator('[role=radio][aria-checked=true]', { hasText: 'second:4b' }).waitFor();
  await tab(page, 'Chat');
  await send(page, 'Hello again');
  await page.getByText('Hello there.').nth(1).waitFor();
  assert.equal(modelsUsed.at(-1), 'second:4b');
});

await step('a model can be added and removed in Settings', async () => {
  await tab(page, 'Settings');
  await page.getByRole('button', { name: /^Model/ }).click();
  await page.getByLabel('Model to add').fill('ollama pull third:2b');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText('Downloading third:2b').waitFor();
  await page.getByText('third:2b is ready').waitFor();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.getByRole('radio', { name: /third:2b/ }).waitFor();
  assert.equal(await page.getByLabel('Remove second:4b').count(), 0, 'the model in use has no remove button');
  await page.getByLabel('Remove third:2b').click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('radio', { name: /third:2b/ }).waitFor({ state: 'detached' });
  assert.deepEqual(installedModels.map((m) => m.name), ['first:8b', 'second:4b']);
});

await step('one press records, the next one sends, and cancelling sends nothing', async () => {
  await tab(page, 'New chat');
  const talk = page.getByRole('button', { name: 'Talk to Mochi' });
  const box = page.getByRole('group', { name: 'Talking to Mochi' });
  await talk.click();
  await box.getByText('Listening').waitFor();
  if (process.env.SHOT_TALK) await page.screenshot({ path: process.env.SHOT_TALK });
  await page.keyboard.press('Escape');
  await box.waitFor({ state: 'detached' });
  assert.equal(await page.getByText('Say two lines please').count(), 0);
  await talk.click();
  await box.getByText('Listening').waitFor();
  await page.keyboard.press('Enter'); // the send button has the focus
  await page.getByText('Say two lines please').first().waitFor();
  await page.getByText('Second.').waitFor();
  assert.equal(readFileSync(recorderLog, 'utf8').trim(), 'start cancel start stop');
});

await step('a reply that breaks off keeps its text and says why', async () => {
  await tab(page, 'New chat');
  await send(page, 'Please crash');
  await page.getByText('stopped unexpectedly').waitFor();
  await page.waitForTimeout(1500); // the chat syncs with the server after a reply
  await page.getByText('It starts well').waitFor();
  await page.getByText('stopped unexpectedly').waitFor();
});

await step('after a restart the model is remembered, and a missed reminder rings', async () => {
  await post('/pc/safety', { trustedTools: ['type_text'] });
  await post('/reminders', { title: 'Take the bread out', trigger_at: Date.now() - 1000 });
  await stopServer();
  await startServer();
  await page.getByRole('status').getByText('Take the bread out').waitFor({ timeout: 15_000 });
  assert.equal((await (await fetch(`${BASE}/health`, { headers })).json()).model, 'second:4b');
  assert.deepEqual((await (await fetch(`${BASE}/pc/status`, { headers })).json()).trustedTools, ['type_text']);
  await page.getByLabel('Dismiss Take the bread out').click();
  await tab(page, 'Tasks');
  await page.getByText(/^Rang /).waitFor();
});

if (errors.length > 0) {
  failed = true;
  console.log(`FAIL  errors in the page\n      ${errors.join('\n      ')}`);
}
await browser.close();
await stopServer();
model.closeAllConnections();
model.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
