import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backUp, openDbOrRestore } from '../src/backup.ts';
import { addMessage, ensureThread, getMessages, openDb } from '../src/db.ts';
import { makeRoomForGame } from '../src/gameWatch.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'mochi-upkeep-'));
const day = (n: number) => new Date(2026, 0, n, 12);

describe('backups', () => {
  const withChat = (path: string, text: string) => {
    const db = openDb(path);
    ensureThread(db, 'chat', 'Chat');
    addMessage(db, 'chat', { role: 'user', content: text });
    return db;
  };

  it('makes one copy a day with the other files, and keeps a week', () => {
    const dir = folder();
    const backups = join(dir, 'backups');
    writeFileSync(join(dir, 'settings.json'), '{"model":"x"}');
    const db = withChat(join(dir, 'muse.db'), 'hello');
    const alsoCopy = [join(dir, 'settings.json'), join(dir, 'missing.json')];
    expect(backUp(db, backups, { now: day(1), alsoCopy })).toContain('mochi-2026-01-01.db');
    expect(backUp(db, backups, { now: day(1), alsoCopy })).toBeNull();
    for (let n = 2; n <= 9; n++) backUp(db, backups, { now: day(n), alsoCopy });
    const files = readdirSync(backups).sort();
    expect(files).toHaveLength(14);
    expect(files[0]).toBe('mochi-2026-01-03-settings.json');
    expect(readFileSync(join(backups, files[0]), 'utf8')).toBe('{"model":"x"}');
    db.close();
  });

  it('goes back to the newest good copy when the database is damaged, and keeps the damaged one', () => {
    const dir = folder();
    const path = join(dir, 'muse.db');
    const backups = join(dir, 'backups');
    const db = withChat(path, 'first');
    backUp(db, backups, { now: day(1) });
    addMessage(db, 'chat', { role: 'user', content: 'second' });
    backUp(db, backups, { now: day(2) });
    db.close();
    writeFileSync(join(backups, 'mochi-2026-01-03.db'), 'not a database, and longer than the header of one '.repeat(20));
    writeFileSync(path, 'rubbish '.repeat(1000));

    const opened = openDbOrRestore(path, backups);
    expect(opened.repaired).toContain('2026-01-02');
    expect(getMessages(opened.db, 'chat').map((m) => m.content)).toEqual(['first', 'second']);
    expect(readdirSync(dir).filter((f) => f.includes('.broken-')).length).toBeGreaterThan(0);
    opened.db.close();
    expect(openDbOrRestore(path, backups).repaired).toBeUndefined();
  });

  it('starts fresh, and says so, when there is no backup', () => {
    const dir = folder();
    const path = join(dir, 'muse.db');
    writeFileSync(path, 'rubbish '.repeat(1000));
    const opened = openDbOrRestore(path, join(dir, 'backups'));
    expect(opened.repaired).toContain('no backup yet');
    ensureThread(opened.db, 'new', 'Works');
  });

  it('finds damage inside the file, and never backs it up', () => {
    const dir = folder();
    const path = join(dir, 'muse.db');
    const backups = join(dir, 'backups');
    const db = withChat(path, 'x'.repeat(50_000));
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const bytes = readFileSync(path);
    bytes.fill(0xff, bytes.length - 60_000, bytes.length - 100);
    writeFileSync(path, bytes);
    expect(openDbOrRestore(path, backups).repaired).toBeDefined();
    expect(existsSync(backups)).toBe(false);
  });

  it('leaves the database alone when the problem is something else', () => {
    const dir = folder();
    expect(() => openDbOrRestore(join(dir, 'no', 'such', 'folder', 'muse.db'), dir)).toThrow();
  });
});

describe('making room for a game', () => {
  const setup = (app: string, over: Partial<Parameters<typeof makeRoomForGame>[0]> = {}) => {
    const free = vi.fn();
    const run = vi.fn(async () => app);
    const deps = { run, free, loaded: async () => true, busy: () => false, lastUsed: () => 0, now: () => 1e9, ...over };
    return { free, run, go: () => makeRoomForGame(deps) };
  };

  it('frees the model for a game', async () => {
    const t = setup('Brawlhalla');
    expect(await t.go()).toBe('Brawlhalla');
    expect(t.free).toHaveBeenCalledOnce();
  });

  it.each(['', 'opera', 'vlc', 'Code'])('keeps it for "%s"', async (app) => {
    const t = setup(app);
    expect(await t.go()).toBeNull();
    expect(t.free).not.toHaveBeenCalled();
  });

  it('never interrupts an answer, waits a minute after one, and does not look when nothing is loaded', async () => {
    for (const over of [{ busy: () => true }, { lastUsed: () => 1e9 - 30_000 }, { loaded: async () => false }]) {
      const t = setup('Brawlhalla', over);
      expect(await t.go()).toBeNull();
      expect(t.run).not.toHaveBeenCalled();
    }
    let busy = false;
    const late = setup('Brawlhalla', { busy: () => busy, run: async () => ((busy = true), 'Brawlhalla') });
    expect(await late.go()).toBeNull();
    expect(late.free).not.toHaveBeenCalled();
  });
});
