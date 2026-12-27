import { HttpError } from './agent.ts';
import type { Db } from './db.ts';
import { notifyPerson } from './notifier.ts';

export type ReminderRepeat = 'none' | 'daily' | 'weekly';
export type ReminderStatus = 'pending' | 'done';

export interface ReminderRecord {
  id: string;
  title: string;
  trigger_at: number;
  repeat: ReminderRepeat;
  status: ReminderStatus;
  created_at: number;
}

function parseTriggerAt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && /^\d+$/.test(value.trim())) return asNum;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  throw new HttpError(400, 'trigger_at must be a valid ISO date or epoch ms');
}

export function createReminder(
  db: Db,
  input: { title: string; trigger_at: unknown; repeat?: unknown },
): ReminderRecord {
  const title = input.title.trim();
  if (!title) throw new HttpError(400, 'title is required');
  const triggerAt = parseTriggerAt(input.trigger_at);
  const repeat = input.repeat === 'daily' || input.repeat === 'weekly' ? input.repeat : 'none';
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO reminders (id, title, trigger_at, repeat, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, title, triggerAt, repeat, 'pending', createdAt);
  return { id, title, trigger_at: triggerAt, repeat, status: 'pending', created_at: createdAt };
}

export function listReminders(db: Db): ReminderRecord[] {
  return db
    .prepare('SELECT id, title, trigger_at, repeat, status, created_at FROM reminders ORDER BY trigger_at ASC')
    .all() as unknown as ReminderRecord[];
}

export function deleteReminder(db: Db, id: string): void {
  const res = db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
  if (res.changes === 0) throw new HttpError(404, 'reminder not found');
}

export function deleteReminderByQuery(
  db: Db,
  queryOrId = '',
): { deleted: number; message: string } {
  const q = queryOrId.trim();
  if (!q || q.toLowerCase() === 'latest' || q.toLowerCase() === 'last') {
    const latest = db
      .prepare("SELECT id, title FROM reminders WHERE status = 'pending' ORDER BY created_at DESC LIMIT 1")
      .get() as { id: string; title: string } | undefined;
    if (!latest) return { deleted: 0, message: 'No pending reminders to delete.' };
    db.prepare('DELETE FROM reminders WHERE id = ?').run(latest.id);
    return { deleted: 1, message: `Deleted reminder "${latest.title}".` };
  }

  const byId = db.prepare('DELETE FROM reminders WHERE id = ?').run(q);
  if (byId.changes > 0) {
    return { deleted: Number(byId.changes), message: `Deleted reminder ${q}.` };
  }

  const matches = db
    .prepare('SELECT id, title FROM reminders WHERE LOWER(title) LIKE ?')
    .all(`%${q.toLowerCase()}%`) as Array<{ id: string; title: string }>;
  if (matches.length === 0) {
    return { deleted: 0, message: `No reminders matched "${q}".` };
  }
  const del = db.prepare('DELETE FROM reminders WHERE id = ?');
  for (const m of matches) del.run(m.id);
  return {
    deleted: matches.length,
    message: `Deleted ${matches.length} reminder${matches.length === 1 ? '' : 's'}: ${matches.map((m) => m.title).join(', ')}.`,
  };
}

/** The next time a repeating reminder rings: same clock time, also across a summer or winter time change. */
export function nextOccurrence(triggerAt: number, repeat: 'daily' | 'weekly', nowMs: number): number {
  const d = new Date(triggerAt);
  do d.setDate(d.getDate() + (repeat === 'daily' ? 1 : 7));
  while (d.getTime() <= nowMs);
  return d.getTime();
}

export async function processDueReminders(deps: {
  db: Db;
  now?: () => Date;
  fetchFn?: typeof fetch;
  ntfyUrl?: string;
  ntfyTopic?: string;
}): Promise<{ triggered: number }> {
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const due = deps.db
    .prepare("SELECT id, title, trigger_at, repeat FROM reminders WHERE status = 'pending' AND trigger_at <= ? ORDER BY trigger_at ASC")
    .all(nowMs) as Array<{ id: string; title: string; trigger_at: number; repeat: ReminderRepeat }>;

  for (const r of due) {
    if (r.repeat === 'none') {
      deps.db.prepare("UPDATE reminders SET status = 'done' WHERE id = ?").run(r.id);
    } else {
      deps.db.prepare('UPDATE reminders SET trigger_at = ? WHERE id = ?').run(nextOccurrence(r.trigger_at, r.repeat, nowMs), r.id);
    }
    await notifyPerson({
      serverUrl: deps.ntfyUrl,
      topic: deps.ntfyTopic,
      title: 'Reminder',
      message: r.title,
      fetchFn: deps.fetchFn,
    });
  }

  return { triggered: due.length };
}
