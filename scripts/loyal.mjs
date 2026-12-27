#!/usr/bin/env node
/**
 * Optional model: Loyal 6GB (Apache 2.0, https://huggingface.co/LoyalAI/loyal-6gb).
 *
 *   npm run loyal            download the engine and model, check them, and make Mochi use them
 *   npm run loyal -- --off   go back to the model Mochi used before (files stay)
 *
 * Ollama can't load this model yet, so Mochi runs a patched llama.cpp for it (see server/src/loyal.ts).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'server', 'models', 'loyal');
const ENV_FILE = path.join(ROOT, 'server', '.env');
const MODEL_ID = 'loyal-6gb';
const DEFAULT_MODEL = 'qwen3:14b';

const ENGINE = {
  url: 'https://github.com/OmiDaHomie/mochi/releases/download/loyal-engine-1/loyal-engine-win-x64.zip',
  sha256: '',
};
const MODEL = {
  url: 'https://huggingface.co/LoyalAI/loyal-6gb/resolve/5a1e0aadca6e25468146e0ef18e1f191102de693/loyal-6gb.gguf',
  sha256: 'fd6c4ab8bad7bd626b70c14fe139818b2501c54ced96130672afc01aed8ec079',
  size: 6_163_839_520,
};

const args = process.argv.slice(2);
const gb = (n) => (n / 1e9).toFixed(1);

async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function keepIfIntact(part, file, expected) {
  console.log('  Checking the file...');
  if ((await sha256(part)) !== expected) {
    rmSync(part, { force: true });
    rmSync(`${part}.json`, { force: true });
    throw new Error('The downloaded file is damaged, so it was deleted. Run this again.');
  }
  rmSync(`${part}.json`, { force: true });
  renameSync(part, file);
}

async function download(url, file, expected) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${file}.part`));
  await keepIfIntact(`${file}.part`, file, expected);
}

const CHUNK = 32 * 1024 * 1024;
const CONNECTIONS = 8;

/**
 * Downloads a big file in pieces over several connections, because Hugging Face limits the speed of each one.
 * Finished pieces are listed next to the file, so an interrupted download continues where it stopped.
 */
export async function downloadLarge(url, file, expected, size, retryMs = 1000) {
  const part = `${file}.part`;
  const listFile = `${part}.json`;
  const count = Math.ceil(size / CHUNK);
  let done = new Set();
  if (existsSync(part) && existsSync(listFile)) {
    try {
      done = new Set(JSON.parse(readFileSync(listFile, 'utf8')));
    } catch {
      // Unreadable list: start again
    }
  }
  const todo = [...Array(count).keys()].filter((i) => !done.has(i));
  const out = await open(part, done.size ? 'r+' : 'w');
  let shown = -1;
  const fetchPiece = async (i) => {
    const start = i * CHUNK;
    const end = Math.min(start + CHUNK, size) - 1;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(300_000) });
        if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length !== end - start + 1) throw new Error('incomplete piece');
        await out.write(data, 0, data.length, start);
        return;
      } catch (e) {
        if (attempt === 6) throw new Error(`The download stopped (${e.message}). Run this again to continue.`, { cause: e });
        await new Promise((r) => setTimeout(r, retryMs * 2 ** attempt));
      }
    }
  };
  let failure = null;
  const worker = async () => {
    while (todo.length && !failure) {
      const i = todo.shift();
      try {
        await fetchPiece(i);
      } catch (e) {
        failure ??= e;
        return;
      }
      done.add(i);
      writeFileSync(listFile, JSON.stringify([...done]));
      const pct = Math.floor((done.size / count) * 100);
      if (pct >= shown + 5) console.log(`  ${(shown = pct)}% of ${gb(size)} GB`);
    }
  };
  try {
    await Promise.all(Array.from({ length: CONNECTIONS }, worker));
  } finally {
    await out.close();
  }
  if (failure) throw failure;
  await keepIfIntact(part, file, expected);
}

/** Changes MODEL in server/.env and remembers the previous one in a comment. */
function setModel(next) {
  const text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  const current = text.match(/^MODEL=(.*)$/m)?.[1].trim();
  const before = text.match(/^# MODEL_BEFORE_LOYAL=(.*)$/m)?.[1].trim();
  const target = next ?? (before || DEFAULT_MODEL);
  if (!next && current !== MODEL_ID) return current ?? DEFAULT_MODEL;
  let out = text.replace(/^# MODEL_BEFORE_LOYAL=.*(?:\r?\n|$)/m, '');
  out = /^MODEL=.*$/m.test(out) ? out.replace(/^MODEL=.*$/m, () => `MODEL=${target}`) : `${out}${out && !out.endsWith('\n') ? '\n' : ''}MODEL=${target}\n`;
  if (next) {
    const previous = current && current !== MODEL_ID ? current : before || DEFAULT_MODEL;
    out = `${out}${out.endsWith('\n') ? '' : '\n'}# MODEL_BEFORE_LOYAL=${previous}\n`;
  }
  writeFileSync(ENV_FILE, out);
  return target;
}

async function install() {
  const engineZip = args[args.indexOf('--engine') + 1];
  const local = args.includes('--engine') ? path.resolve(engineZip) : null;
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The engine for this model is only built for 64-bit Windows.');
  if (!local && !ENGINE.sha256) throw new Error('The Windows engine for Loyal 6GB has not been published yet, so nothing was downloaded.');
  mkdirSync(DIR, { recursive: true });

  const modelFile = path.join(DIR, 'loyal-6gb.gguf');
  if (!existsSync(modelFile)) {
    const { bavail, bsize } = await statfs(DIR);
    const need = MODEL.size - (statSync(`${modelFile}.part`, { throwIfNoEntry: false })?.size ?? 0) + 1e9;
    if (bavail * bsize < need) throw new Error(`Not enough disk space: ${gb(need)} GB needed, ${gb(bavail * bsize)} GB free.`);
  }

  const engineDir = path.join(DIR, 'engine');
  const stamp = path.join(engineDir, '.sha256');
  const wanted = local ? await sha256(local) : ENGINE.sha256;
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== wanted) {
    console.log('Getting the engine (Mochi must be closed)...');
    const zip = local ?? path.join(DIR, 'engine.zip');
    if (!local) await download(ENGINE.url, zip, wanted);
    rmSync(engineDir, { recursive: true, force: true });
    mkdirSync(engineDir);
    // Windows' own tar reads zip files. Full path, because Git for Windows adds one that doesn't.
    const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const r = spawnSync(tar, ['-xf', zip, '-C', engineDir], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`Could not unpack the engine: ${r.stderr || r.error?.message}`);
    writeFileSync(stamp, wanted);
    if (!local) rmSync(zip, { force: true });
  }
  if (!existsSync(modelFile)) {
    console.log(`Downloading Loyal 6GB (${gb(MODEL.size)} GB). If it stops, run this again to continue.`);
    await downloadLarge(MODEL.url, modelFile, MODEL.sha256, MODEL.size);
  }
  setModel(MODEL_ID);
  console.log('\nLoyal 6GB is ready. Start Mochi to use it. To switch back: npm run loyal -- --off');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (args.includes('--off')) console.log(`Mochi will use ${setModel(null)} next time it starts.`);
    else await install();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
