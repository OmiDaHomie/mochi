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
import { statfs } from 'node:fs/promises';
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

/** Downloads to `<file>.part`, continuing an interrupted one, and only keeps a file whose checksum matches. */
async function download(url, file, expected) {
  const part = `${file}.part`;
  const have = existsSync(part) ? statSync(part).size : 0;
  const res = await fetch(url, have ? { headers: { Range: `bytes=${have}-` } } : {});
  if (res.status !== 416) {
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
    const resumed = res.status === 206;
    let done = resumed ? have : 0;
    const total = done + Number(res.headers.get('content-length') ?? 0);
    let shown = -1;
    const progress = async function* (chunks) {
      for await (const chunk of chunks) {
        done += chunk.length;
        const pct = total ? Math.floor((done / total) * 100) : 0;
        if (pct !== shown && pct % 5 === 0) console.log(`  ${(shown = pct)}%  ${gb(done)} of ${gb(total)} GB`);
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
  }
  console.log('  Checking the file...');
  if ((await sha256(part)) !== expected) {
    rmSync(part, { force: true });
    throw new Error('The downloaded file is damaged, so it was deleted. Run this again.');
  }
  renameSync(part, file);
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
    const part = `${modelFile}.part`;
    const need = MODEL.size - (existsSync(part) ? statSync(part).size : 0) + 1e9;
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
    await download(MODEL.url, modelFile, MODEL.sha256);
  }
  setModel(MODEL_ID);
  console.log('\nLoyal 6GB is ready. Start Mochi to use it. To switch back: npm run loyal -- --off');
}

try {
  if (args.includes('--off')) console.log(`Mochi will use ${setModel(null)} next time it starts.`);
  else await install();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
