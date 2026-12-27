import { describe, expect, it } from 'vitest';
import { dueNow, groupTasksByDay } from './dueDates';
import type { WorkspaceTaskItem } from './workspaceClient';

const now = new Date(2026, 11, 27, 23, 30);
const task = (title: string, dueDate: string | null, extra: Partial<WorkspaceTaskItem> = {}): WorkspaceTaskItem =>
  ({ id: title, title, dueDate, priority: 'med', done: false, createdAt: 0, updatedAt: 0, ...extra }) as WorkspaceTaskItem;

describe('groupTasksByDay', () => {
  it('names near days and keeps undated tasks last', () => {
    const groups = groupTasksByDay(
      [
        task('none', null),
        task('later', '2027-02-03'),
        task('wed', '2026-12-30'),
        task('tomorrow', '2026-12-28'),
        task('today', '2026-12-27'),
        task('late', '2026-12-01'),
      ],
      now,
      'en-GB',
    );
    expect(groups.map((g) => [g.title, g.date])).toEqual([
      ['Overdue', ''],
      ['Today', '27 Dec'],
      ['Tomorrow', '28 Dec'],
      ['Wednesday', '30 Dec'],
      ['Wednesday 3 February', ''],
      ['No date', ''],
    ]);
  });

  it('puts high priority first and does not call a finished task overdue', () => {
    const [first, ...rest] = groupTasksByDay(
      [task('b', '2026-12-27'), task('a', '2026-12-27', { priority: 'high' }), task('old', '2026-12-20', { done: true })],
      now,
      'en-GB',
    );
    expect(first.title).toBe('Sunday 20 December');
    expect(rest[0].tasks.map((t) => t.title)).toEqual(['a', 'b']);
  });

  it('shows a due date it cannot read instead of hiding the task', () => {
    expect(groupTasksByDay([task('x', 'next week')], now)[0].title).toBe('next week');
  });
});

it('dueNow counts open tasks due today or earlier', () => {
  const list = [task('a', '2026-12-27'), task('b', '2026-12-28'), task('c', '2026-12-01'), task('d', '2026-12-27', { done: true }), task('e', null)];
  expect(dueNow(list, now).map((t) => t.title)).toEqual(['a', 'c']);
});
