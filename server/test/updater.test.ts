import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server.ts';
import type { UpdateStatus } from '../src/updater.ts';

const SCRIPT = resolve(import.meta.dirname, '..', '..', 'scripts', 'update.mjs');

/** A tiny stand-in for the Mochi repository: same layout, no dependencies, and a build that copies one file. */
describe('scripts/update.mjs', { timeout: 120_000 }, () => {
  let tmp: string;
  let origin: string;
  let copy: string;
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' }).trim();
  const put = (root: string, file: string, text: string) => {
    mkdirSync(resolve(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const release = (files: Record<string, string>, message: string) => {
    for (const [f, t] of Object.entries(files)) put(origin, f, t);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', message);
  };
  const BUILD = "const fs=require('fs');fs.mkdirSync('dist',{recursive:true});fs.copyFileSync('version.txt','dist/version.txt')";
  // A port nothing listens on, so a Mochi running on this machine doesn't matter.
  const env = { ...process.env, PORT: '59' };
  const update = (...a: string[]) => spawnSync(process.execPath, [join(copy, 'scripts', 'update.mjs'), ...a], { cwd: copy, encoding: 'utf8', env });
  const check = () => JSON.parse(update('--check').stdout) as UpdateStatus;
  const read = (f: string) => readFileSync(join(copy, f), 'utf8');

  beforeEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = mkdtempSync(join(tmpdir(), 'mochi-update-'));
    origin = join(tmp, 'origin');
    copy = join(tmp, 'copy');
    mkdirSync(join(origin, 'scripts'), { recursive: true });
    git(origin, 'init', '-q', '-b', 'main');
    copyFileSync(SCRIPT, join(origin, 'scripts', 'update.mjs'));
    const files: Record<string, string> = { '.gitignore': 'node_modules/\ndist/\nserver/logs/\n', 'version.txt': 'one', 'notes.md': 'original', 'build.cjs': BUILD };
    for (const p of ['', 'server/', 'desktop/']) {
      const pkg = { name: `x${p.replace('/', '')}`, version: '1.0.0' };
      files[`${p}package.json`] = JSON.stringify({ ...pkg, ...(p ? {} : { scripts: { build: 'node build.cjs' } }) });
      files[`${p}package-lock.json`] = JSON.stringify({ ...pkg, lockfileVersion: 3, requires: true, packages: { '': pkg } });
    }
    release(files, 'first');
    git(tmp, 'clone', '-q', origin, copy);
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('reports, then installs, a new version', () => {
    expect(check()).toMatchObject({ supported: true, canUpdate: false, behind: 0 });
    release({ 'version.txt': 'two' }, 'Add tea timer');
    expect(check()).toMatchObject({ canUpdate: true, behind: 1, commits: [{ subject: 'Add tea timer' }] });

    expect(update().status).toBe(0);
    expect(read('dist/version.txt')).toBe('two');
    expect(check()).toMatchObject({ behind: 0, lastResult: { ok: true } });
  });

  it('keeps local edits, and ignores lockfiles rewritten by npm install', () => {
    put(copy, 'notes.md', 'my own words');
    put(copy, 'server/package-lock.json', '{"rewritten":true}');
    release({ 'version.txt': 'two', 'server/package-lock.json': git(origin, 'show', 'HEAD:server/package-lock.json') + '\n' }, 'second');
    expect(update().status).toBe(0);
    expect(read('notes.md')).toBe('my own words');
    expect(read('version.txt')).toBe('two');
  });

  it('refuses rather than overwrite an edited file', () => {
    put(copy, 'notes.md', 'my own words');
    release({ 'notes.md': 'theirs' }, 'second');
    expect(check()).toMatchObject({ canUpdate: false, conflicts: ['notes.md'] });
    expect(update().status).toBe(1);
    expect(read('notes.md')).toBe('my own words');
    expect(read('version.txt')).toBe('one');
  });

  it('goes back to the old version when the new one does not build', () => {
    put(copy, 'notes.md', 'my own words');
    const before = git(copy, 'rev-parse', 'HEAD');
    release({ 'version.txt': 'broken', 'build.cjs': 'process.exit(1)' }, 'second');
    expect(update().status).toBe(1);
    expect(git(copy, 'rev-parse', 'HEAD')).toBe(before);
    expect(read('dist/version.txt')).toBe('one');
    expect(read('notes.md')).toBe('my own words');
    expect(check().lastResult?.message).toContain('went back to');
  });

  it('leaves copies it cannot fast-forward alone', () => {
    put(copy, 'mine.txt', 'x');
    git(copy, 'add', '-A');
    git(copy, 'commit', '-qm', 'mine');
    release({ 'version.txt': 'two' }, 'second');
    expect(check()).toMatchObject({ canUpdate: false, reason: expect.stringContaining('of its own') });

    git(copy, 'checkout', '-qb', 'feature');
    expect(check()).toMatchObject({ supported: false, reason: expect.stringContaining('feature') });

    rmSync(join(copy, '.git'), { recursive: true, force: true });
    git(tmp, 'init', '-q');
    expect(check()).toMatchObject({ supported: false, reason: expect.stringContaining('another git repository') });
    rmSync(join(tmp, '.git'), { recursive: true, force: true });
    expect(check()).toMatchObject({ supported: false, reason: expect.stringContaining('git clone') });
  });

  it('waits for Mochi to close first', async () => {
    release({ 'version.txt': 'two' }, 'second');
    const running = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 2500)'], { stdio: 'ignore' });
    const updating = spawn(process.execPath, [join(copy, 'scripts', 'update.mjs'), '--apply', '--wait-pid', String(running.pid)], { cwd: copy, env, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1200));
    expect(read('version.txt')).toBe('one');
    expect(await new Promise((r) => updating.on('exit', r))).toBe(0);
    expect(read('version.txt')).toBe('two');
    expect(existsSync(join(copy, 'dist', 'version.txt'))).toBe(true);
  });
});

describe('/update routes', () => {
  const status: UpdateStatus = { supported: true, canUpdate: true, behind: 1, commits: [], lastResult: null };
  const updater = { status: vi.fn(async (_o: { fetch: boolean }) => ({ ...status })), start: vi.fn() };
  const app = createApp(
    { db: openDb(':memory:'), chat: async () => ({ role: 'assistant', content: 'ok' }) },
    { deviceToken: 'tok', corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'm', updater },
  );
  let base = '';
  const send = (path: string, body?: unknown, token = 'tok') =>
    fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  beforeAll(async () => {
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });
  afterAll(() => void app.close());
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MOCHI_DESKTOP_PID;
  });

  it('contacts the remote only when asked to check', async () => {
    await send('/update/status');
    expect(updater.status).toHaveBeenLastCalledWith({ fetch: false });
    await send('/update/check', {});
    expect(updater.status).toHaveBeenLastCalledWith({ fetch: true });
  });

  it('starts an update, and needs the token', async () => {
    expect((await send('/update/apply', {}, 'wrong')).status).toBe(401);
    expect(updater.start).not.toHaveBeenCalled();
    expect((await send('/update/apply', { desktopPid: 42 })).status).toBe(202);
    expect(updater.start).toHaveBeenCalledWith({ desktopPid: 42 });
  });

  it('refuses when there is nothing to install or the desktop app would stay open', async () => {
    process.env.MOCHI_DESKTOP_PID = '42';
    expect((await send('/update/apply', {})).status).toBe(409);
    delete process.env.MOCHI_DESKTOP_PID;
    updater.status.mockResolvedValueOnce({ ...status, canUpdate: false });
    expect((await send('/update/apply', {})).status).toBe(409);
    expect(updater.start).not.toHaveBeenCalled();
  });
});
