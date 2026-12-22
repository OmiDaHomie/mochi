import { HttpError } from './agent.ts';
import type { Db } from './db.ts';
import { sendNtfyNotification } from './notifier.ts';
import type { ProactiveFeedItem } from './proactive.ts';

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

const DAY_MS = 24 * 3600_000;

export async function processDueReminders(deps: {
  db: Db;
  now?: () => Date;
  fetchFn?: typeof fetch;
  ntfyUrl?: string;
  ntfyTopic?: string;
}): Promise<{ triggered: number; items: ProactiveFeedItem[] }> {
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const due = deps.db
    .prepare("SELECT id, title, trigger_at, repeat FROM reminders WHERE status = 'pending' AND trigger_at <= ? ORDER BY trigger_at ASC")
    .all(nowMs) as Array<{ id: string; title: string; trigger_at: number; repeat: ReminderRepeat }>;

  const items: ProactiveFeedItem[] = [];
  for (const r of due) {
    const feedItem: ProactiveFeedItem = {
      id: crypto.randomUUID(),
      kind: 'nudge',
      title: `Reminder: ${r.title}`,
      say: `Reminder: ${r.title}`,
      cards: [],
      action_id: null,
      status: 'active',
      created_at: nowMs,
    };
    deps.db
      .prepare(
        'INSERT INTO proactive_feed (id, kind, title, say, cards_json, action_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        feedItem.id,
        feedItem.kind,
        feedItem.title,
        feedItem.say,
        '[]',
        null,
        feedItem.status,
        feedItem.created_at,
      );
    items.push(feedItem);

    if (r.repeat === 'daily' || r.repeat === 'weekly') {
      const step = r.repeat === 'daily' ? DAY_MS : 7 * DAY_MS;
      let nextAt = r.trigger_at + step;
      while (nextAt <= nowMs) nextAt += step;
      deps.db.prepare('UPDATE reminders SET trigger_at = ? WHERE id = ?').run(nextAt, r.id);
    } else {
      deps.db.prepare("UPDATE reminders SET status = 'done' WHERE id = ?").run(r.id);
    }

    await sendNtfyNotification({
      serverUrl: deps.ntfyUrl,
      topic: deps.ntfyTopic,
      title: feedItem.title,
      message: feedItem.say,
      fetchFn: deps.fetchFn,
    });
  }

  return { triggered: items.length, items };
}
