import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { openDb, type Db } from './db.ts';

const DAILY = /^mochi-\d{4}-\d{2}-\d{2}\.db$/;
const KEEP = 7;
/** Photos live in the database, so a very big one keeps fewer copies. */
const BIG_BYTES = 500_000_000;
const KEEP_BIG = 2;

const localDay = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

function assertHealthy(db: Db): void {
  const { quick_check } = db.prepare('PRAGMA quick_check(1)').get() as { quick_check: string };
  if (quick_check !== 'ok') throw new Error(`database disk image is malformed: ${quick_check}`);
}

/** Newest first. */
function dailyBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => DAILY.test(f))
    .sort()
    .reverse()
    .map((f) => join(dir, f));
}

/**
 * Copies the database, once a day, and the other files given. A damaged database is never copied over a good one.
 * Returns the new copy, or null when today's is already there.
 */
export function backUp(db: Db, dir: string, { now = new Date(), alsoCopy = [] as string[] } = {}): string | null {
  const day = localDay(now);
  const file = join(dir, `mochi-${day}.db`);
  if (existsSync(file)) return null;
  assertHealthy(db);
  mkdirSync(dir, { recursive: true });
  // Under another name until it is complete, so a power cut never leaves half a backup.
  const part = `${file}.part`;
  rmSync(part, { force: true });
  db.prepare('VACUUM INTO ?').run(part);
  renameSync(part, file);

  for (const f of alsoCopy) {
    if (existsSync(f)) copyFileSync(f, join(dir, `mochi-${day}-${basename(f)}`));
  }
  const keep = statSync(file).size > BIG_BYTES ? KEEP_BIG : KEEP;
  for (const old of dailyBackups(dir).slice(keep)) {
    const prefix = basename(old, '.db');
    for (const f of readdirSync(dir)) if (f.startsWith(prefix)) rmSync(join(dir, f), { force: true });
  }
  return file;
}

/** SQLite's codes for a damaged file. A busy or locked database is not one. */
function isDamaged(e: unknown): boolean {
  const { errcode, message } = e as { errcode?: number; message?: string };
  return errcode === 11 || errcode === 26 || /malformed|not a database/i.test(message ?? '');
}

export interface OpenedDb {
  db: Db;
  /** Set when the database was damaged, with what was done about it, worded for the person. */
  repaired?: string;
}

/** Opens the database. If it is damaged, sets it aside and goes back to the newest backup that works. */
export function openDbOrRestore(path: string, backupDir: string): OpenedDb {
  const open = () => {
    const db = openDb(path);
    try {
      assertHealthy(db);
      return db;
    } catch (e) {
      db.close();
      throw e;
    }
  };
  try {
    return { db: open() };
  } catch (e) {
    if (!isDamaged(e)) throw e;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const aside = `${path}.broken-${stamp}`;
  renameSync(path, aside);
  for (const end of ['-wal', '-shm']) if (existsSync(path + end)) renameSync(path + end, aside + end);
  const kept = `The damaged file is kept as ${basename(aside)}.`;
  for (const backup of dailyBackups(backupDir)) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(backup, path);
      const db = open();
      return { db, repaired: `Your saved chats and notes were damaged, so I went back to the copy from ${basename(backup).slice(6, 16)}. ${kept}` };
    } catch {
      for (const end of ['', '-wal', '-shm']) rmSync(path + end, { force: true });
    }
  }
  return { db: open(), repaired: `Your saved chats and notes were damaged and there was no backup yet, so I started fresh. ${kept}` };
}
