import type { Reminder, WorkspaceTaskItem } from './workspaceClient';

export interface TaskGroup {
  key: string;
  title: string;
  /** Short date beside the title, empty when it would repeat it. */
  date: string;
  tasks: WorkspaceTaskItem[];
}

/** Local calendar day as YYYY-MM-DD. toISOString would give the UTC day, which is wrong near midnight. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseDay(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dayKey(d) === m[0] ? d : null;
}

const PRIORITY_ORDER = { high: 0, med: 1, low: 2 } as const;

/** Groups tasks by due day: overdue, today, tomorrow, then each later day, and no date last. */
export function groupTasksByDay(tasks: WorkspaceTaskItem[], now = new Date(), locale?: string): TaskGroup[] {
  const today = dayKey(now);
  const tomorrow = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const weekAhead = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
  const groups = new Map<string, TaskGroup & { order: string }>();

  for (const task of tasks) {
    const day = task.dueDate ? parseDay(task.dueDate) : null;
    const id = day ? dayKey(day) : '';
    const overdue = Boolean(day) && id < today && !task.done;
    const key = !day ? (task.dueDate ? `other:${task.dueDate}` : 'none') : overdue ? 'overdue' : id;
    let group = groups.get(key);
    if (!group) {
      const short = day?.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) ?? '';
      const long = day?.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }) ?? '';
      const near = id > tomorrow && id < weekAhead;
      group = {
        key,
        order: !day ? (task.dueDate ? '~1' : '~2') : overdue ? '0' : id,
        title: !day
          ? task.dueDate || 'No date'
          : overdue
            ? 'Overdue'
            : id === today
              ? 'Today'
              : id === tomorrow
                ? 'Tomorrow'
                : near
                  ? day.toLocaleDateString(locale, { weekday: 'long' })
                  : long,
        date: day && !overdue && (id === today || id === tomorrow || near) ? short : '',
        tasks: [],
      };
      groups.set(key, group);
    }
    group.tasks.push(task);
  }

  return [...groups.values()]
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map(({ key, title, date, tasks: list }) => ({
      key,
      title,
      date,
      tasks: list.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]),
    }));
}

/** Open tasks due today or earlier. */
export function dueNow(tasks: WorkspaceTaskItem[], now = new Date()): WorkspaceTaskItem[] {
  const today = dayKey(now);
  return tasks.filter((t) => !t.done && t.dueDate && parseDay(t.dueDate) && t.dueDate.slice(0, 10) <= today);
}

/** "Today 18:00", "Every day 08:00", "Every Monday 09:30", or "Rang 14:05" once it has. */
export function reminderTime(r: Reminder, now = new Date(), locale?: string): string {
  const at = new Date(r.trigger_at);
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (r.status === 'done') return `Rang ${time}`;
  if (r.repeat === 'daily') return `Every day ${time}`;
  if (r.repeat === 'weekly') return `Every ${at.toLocaleDateString(locale, { weekday: 'long' })} ${time}`;
  const day = dayKey(at);
  if (day === dayKey(now)) return `Today ${time}`;
  if (day === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))) return `Tomorrow ${time}`;
  return `${at.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${time}`;
}
