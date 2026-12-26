#!/usr/bin/env node
/**
 * Updates a git install of Mochi to the newest commit on origin/main.
 *
 *   npm run update                 update from a terminal (close Mochi first)
 *   node scripts/update.mjs --status | --check
 *                                  print JSON for the app; --check contacts the git remote, --status does not
 *   node scripts/update.mjs --apply --wait-pid <pid> --relaunch desktop|server
 *                                  what the Update button starts, detached, just before Mochi closes
 *
 * Mochi has to be closed while this runs: Windows locks electron.exe and esbuild.exe while they are in use.
 * Only Node built-ins here, because node_modules may be missing or half replaced.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const LOG_DIR = path.join(ROOT, 'server', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'update.log');
const RESULT_FILE = path.join(LOG_DIR, 'update-result.json');
const BRANCH = 'main';
const REMOTE_REF = `refs/remotes/origin/${BRANCH}`;
const PACKAGES = ['', 'server', 'desktop'];
const LOCKFILES = PACKAGES.map((p) => path.posix.join(p, 'package-lock.json'));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const quiet = flag('--check') || flag('--status');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** npm passes its own settings down through npm_* variables, which would redirect the installs below. */
function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^npm_/i.test(k) && k !== 'NODE_ENV' && k !== 'MOCHI_DESKTOP_PID') env[k] = v;
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0' };
}

function log(line) {
  if (quiet) return;
  console.log(line);
  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
}

function git(...a) {
  const r = spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', env: cleanEnv(), windowsHide: true, timeout: 120_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git ${a[0]} failed`).trim());
  return r.stdout.replace(/\s+$/, '');
}
const gitLines = (...a) => git('-c', 'core.quotepath=off', ...a).split('\n').filter(Boolean);

function commitInfo(ref) {
  const [sha, date, subject] = git('log', '-1', '--format=%h%x1f%cI%x1f%s', ref).split('\x1f');
  return { sha, date, subject };
}

function readLastResult() {
  try {
    return JSON.parse(readFileSync(RESULT_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeResult(result) {
  mkdirSync(LOG_DIR, { recursive: true });
  writeFileSync(RESULT_FILE, JSON.stringify({ ...result, finishedAt: Date.now() }, null, 2));
}

/** Works out whether this copy can update, and what an update would bring. */
function inspect({ fetch }) {
  const base = { supported: false, canUpdate: false, behind: 0, commits: [], lastResult: readLastResult() };
  const no = (reason, extra = {}) => ({ ...base, ...extra, reason });
  let prefix;
  try {
    // Where ROOT sits inside its repository: empty at the top. Comparing paths instead breaks on Windows, where one
    // folder can be spelled several ways (C:\\Users\\RUNNER~1 and C:\\Users\\runneradmin).
    prefix = git('rev-parse', '--show-prefix');
  } catch (e) {
    return no(
      e.code === 'ENOENT'
        ? 'Git is not installed, so Mochi cannot update itself.'
        : 'This copy of Mochi was not installed with git clone, so it cannot update itself. Clone the repository once to get updates.',
    );
  }
  if (prefix) return no('Mochi is inside another git repository, so it cannot update itself.');

  const current = commitInfo('HEAD');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== BRANCH) return no(`This copy is on "${branch}". Switch to "${BRANCH}" to get updates.`, { current });

  if (fetch) {
    try {
      git('fetch', '--quiet', 'origin', `+refs/heads/${BRANCH}:${REMOTE_REF}`);
    } catch (e) {
      return no(`Could not check for updates: ${e.message.split('\n')[0]}`, { current });
    }
  }
  let latest;
  try {
    latest = commitInfo(REMOTE_REF);
  } catch {
    return { ...base, supported: true, current };
  }
  const [ahead, behind] = git('rev-list', '--left-right', '--count', `HEAD...${REMOTE_REF}`).split(/\s+/).map(Number);
  const commits = gitLines('log', '-20', '--no-merges', '--format=%h%x1f%s', `HEAD..${REMOTE_REF}`).map((l) => {
    const [sha, subject] = l.split('\x1f');
    return { sha, subject };
  });
  const found = { ...base, supported: true, current, latest, behind, commits };
  if (behind === 0) return found;
  if (ahead > 0) {
    return { ...found, reason: `This copy has ${ahead} commit(s) of its own. Merge origin/${BRANCH} by hand.` };
  }
  // Edits to files the update doesn't touch are kept. Lockfiles are rewritten by npm install, so they don't count.
  const incoming = new Set(gitLines('diff', '--name-only', 'HEAD', REMOTE_REF));
  const edited = [...gitLines('diff', '--name-only', 'HEAD'), ...gitLines('ls-files', '--others', '--exclude-standard')];
  const conflicts = edited.filter((f) => incoming.has(f) && !LOCKFILES.includes(f));
  if (conflicts.length) {
    return { ...found, conflicts, reason: `You changed files this update also changes: ${conflicts.slice(0, 5).join(', ')}` };
  }
  return { ...found, canUpdate: true };
}

function run(command, cwd) {
  log(`> ${command}${cwd === ROOT ? '' : `  (in ${path.basename(cwd)})`}`);
  // Fixed command strings only. npm is a .cmd file on Windows and needs a shell.
  const r = spawnSync(command, { cwd, shell: true, encoding: 'utf8', env: cleanEnv(), windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (out) log(out.split('\n').slice(-25).join('\n'));
  if (r.status !== 0) throw new Error(`"${command}" failed${cwd === ROOT ? '' : ` in ${path.basename(cwd)}`}`);
}

async function install(dir) {
  try {
    run('npm ci --no-audit --no-fund', dir);
  } catch {
    log('Trying that install once more in case a file was still in use.');
    await sleep(4000);
    run('npm ci --no-audit --no-fund', dir);
  }
}

async function installAndBuild(from, to) {
  const changed = new Set(gitLines('diff', '--name-only', from, to));
  for (const p of PACKAGES) {
    const dir = path.join(ROOT, p);
    const manifests = ['package.json', 'package-lock.json'].map((f) => path.posix.join(p, f));
    if (manifests.some((f) => changed.has(f)) || !existsSync(path.join(dir, 'node_modules'))) await install(dir);
  }
  run('npm run build', ROOT);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function waitForExit(pids, ms = 30_000) {
  const until = Date.now() + ms;
  while (pids.some(isAlive)) {
    if (Date.now() > until) return false;
    await sleep(300);
  }
  await sleep(1500); // helper processes (esbuild, PowerShell, Whisper) let go of their files just after
  return true;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
}

async function apply() {
  const before = inspect({ fetch: true });
  if (!before.supported || before.reason) return { ok: false, message: before.reason ?? 'Cannot update.' };
  if (before.behind === 0) return { ok: true, message: 'Mochi is already up to date.' };

  const prev = git('rev-parse', 'HEAD');
  const target = git('rev-parse', REMOTE_REF);
  log(`Updating ${before.current.sha} -> ${before.latest.sha} (${before.behind} commits)`);
  const discardLockEdits = () => {
    const dirty = gitLines('diff', '--name-only', 'HEAD').filter((f) => LOCKFILES.includes(f));
    if (dirty.length) git('checkout', 'HEAD', '--', ...dirty);
  };
  discardLockEdits();
  git('merge', '--ff-only', '--quiet', target);
  try {
    await installAndBuild(prev, target);
    return { ok: true, message: `Updated to ${before.latest.sha}: ${before.latest.subject}`, from: before.current.sha, to: before.latest.sha };
  } catch (e) {
    log(`Update failed: ${e.message}. Going back to ${before.current.sha}.`);
    discardLockEdits();
    git('reset', '--keep', '--quiet', prev); // --keep refuses rather than lose local edits
    try {
      await installAndBuild(target, prev);
      return { ok: false, message: `The update failed (${e.message}), so Mochi went back to ${before.current.sha}. Details: server/logs/update.log` };
    } catch (e2) {
      return { ok: false, message: `The update failed (${e.message}) and restoring the old version did too (${e2.message}). Run "npm run setup" in the Mochi folder.` };
    }
  }
}

function relaunch(kind) {
  const [cwd, argv] =
    kind === 'desktop'
      ? [path.join(ROOT, 'desktop'), ['node_modules/electron/cli.js', '.']]
      : [path.join(ROOT, 'server'), ['node_modules/tsx/dist/cli.mjs', 'src/main.ts']];
  log(`Restarting Mochi (${kind})`);
  spawn(process.execPath, argv, { cwd, env: cleanEnv(), detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

if (quiet) {
  let out;
  try {
    out = inspect({ fetch: flag('--check') });
  } catch (e) {
    out = { supported: false, canUpdate: false, behind: 0, commits: [], lastResult: readLastResult(), reason: e.message };
  }
  console.log(JSON.stringify(out));
} else {
  const pids = values('--wait-pid').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const kind = values('--relaunch')[0];
  let result;
  if (!(await waitForExit(pids))) {
    result = { ok: false, message: 'Mochi did not close in time, so nothing was changed. Quit it and try again.' };
  } else if (!pids.length && (await portInUse(Number(process.env.PORT || 8787)))) {
    result = { ok: false, message: 'Mochi is running. Quit it (tray icon, then Quit) and run this again.' };
  } else {
    result = await apply().catch((e) => ({ ok: false, message: `The update stopped: ${e.message}` }));
  }
  log(result.message);
  writeResult(result);
  if ((kind === 'desktop' || kind === 'server') && !pids.some(isAlive)) relaunch(kind);
  process.exitCode = result.ok ? 0 : 1;
}
