import React, { useMemo, useState } from 'react';
import { Bell, Plus, Trash2 } from 'lucide-react';
import type { Reminder, WorkspaceTaskItem, WorkspaceTaskPriority } from '../lib/workspaceClient';
import { groupTasksByDay, reminderTime } from '../lib/dueDates';
import { CheckBox, field, iconButton, Page, PageTitle, primaryButton, quietButton, Segmented, UndoBar } from './ui';

interface TasksViewProps {
  tasks: WorkspaceTaskItem[];
  reminders: Reminder[];
  onDeleteReminder: (id: string) => void;
  onCreate: (input: { title: string; priority: WorkspaceTaskPriority; dueDate: string | null }) => Promise<void>;
  onUpdate: (
    id: string,
    patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>,
  ) => Promise<void>;
  onDelete: (task: WorkspaceTaskItem) => Promise<void>;
  onUndoDelete: (task: WorkspaceTaskItem) => Promise<void>;
}

type Filter = 'open' | 'done' | 'all';

const PRIORITIES = [
  { id: 'low', label: 'Low' },
  { id: 'med', label: 'Medium' },
  { id: 'high', label: 'High' },
] as const;

const EMPTY: Record<Filter, string> = {
  open: 'Nothing left to do',
  done: 'No finished tasks yet',
  all: 'No tasks yet',
};

const Details: React.FC<{
  priority: WorkspaceTaskPriority;
  due: string;
  onPriority: (p: WorkspaceTaskPriority) => void;
  onDue: (d: string) => void;
}> = ({ priority, due, onPriority, onDue }) => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <Segmented label="Priority" options={PRIORITIES} value={priority} onChange={onPriority} />
    <input
      type="date"
      aria-label="Due date"
      value={due}
      onChange={(e) => onDue(e.target.value)}
      className={`${field} h-11 !w-auto text-[15px]`}
    />
  </div>
);

export const TasksView: React.FC<TasksViewProps> = ({ tasks, reminders, onDeleteReminder, onCreate, onUpdate, onDelete, onUndoDelete }) => {
  const [filter, setFilter] = useState<Filter>('open');
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<WorkspaceTaskPriority>('med');
  const [due, setDue] = useState('');
  const [editing, setEditing] = useState<{ id: string; title: string; priority: WorkspaceTaskPriority; due: string } | null>(null);
  const [deleted, setDeleted] = useState<WorkspaceTaskItem | null>(null);

  const groups = useMemo(
    () => groupTasksByDay(tasks.filter((t) => filter === 'all' || t.done === (filter === 'done'))),
    [tasks, filter],
  );

  // Coming up, plus those that rang in the last day in case one was missed
  const [openedAt] = useState(() => Date.now());
  const shownReminders = reminders.filter((r) => r.status === 'pending' || r.trigger_at > openedAt - 24 * 3600_000);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await onCreate({ title: title.trim(), priority, dueDate: due || null });
    setTitle('');
    setDue('');
    setPriority('med');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.title.trim()) return;
    await onUpdate(editing.id, { title: editing.title.trim(), priority: editing.priority, dueDate: editing.due || null });
    setEditing(null);
  };

  const handleDelete = async (task: WorkspaceTaskItem) => {
    setEditing(null);
    setDeleted(task);
    await onDelete(task);
  };

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PageTitle>Tasks</PageTitle>
        <Segmented
          label="Show"
          options={[
            { id: 'open', label: 'Open' },
            { id: 'done', label: 'Done' },
            { id: 'all', label: 'All' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="mt-6 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-1.5 focus-within:border-[var(--accent)]"
      >
        <div className="flex items-center gap-1">
          <input
            type="text"
            aria-label="New task"
            placeholder="Add a task"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-11 min-w-0 flex-1 bg-transparent px-2.5 text-[16px] outline-none placeholder:text-[var(--ink-muted)]"
          />
          <button type="submit" aria-label="Add task" className={`${primaryButton} w-11 !px-0`}>
            <Plus className="h-5 w-5" strokeWidth={1.8} />
          </button>
        </div>
        {title.trim() && (
          <div className="pt-1.5">
            <Details priority={priority} due={due} onPriority={setPriority} onDue={setDue} />
          </div>
        )}
      </form>

      {deleted && (
        <div className="mt-4">
          <UndoBar
            title={deleted.title}
            onUndo={() => {
              void onUndoDelete(deleted);
              setDeleted(null);
            }}
            onDismiss={() => setDeleted(null)}
          />
        </div>
      )}

      {filter !== 'done' && shownReminders.length > 0 && (
        <section className="mt-6">
          <h2 className="pb-2 text-[14px] font-medium leading-5 text-[var(--ink-muted)]">Reminders</h2>
          <ul>
            {shownReminders.map((r) => (
              <li key={r.id} className="flex min-h-[52px] items-center gap-3 border-t border-[var(--border-soft)]">
                <Bell className="h-[22px] w-[22px] shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />
                <span className="min-w-0 flex-1 break-words py-3 text-[16px] leading-6">{r.title}</span>
                <span className="shrink-0 text-right text-[14px] leading-5 text-[var(--ink-muted)]">{reminderTime(r)}</span>
                <button type="button" onClick={() => onDeleteReminder(r.id)} aria-label={`Delete reminder ${r.title}`} className={`${iconButton} -mr-3`}>
                  <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {groups.length === 0 && <p className="mt-12 text-center text-[16px] text-[var(--ink-muted)]">{EMPTY[filter]}</p>}

      {groups.map((group) => (
        <section key={group.key} className="mt-6">
          <h2 className="flex justify-between pb-2 text-[14px] font-medium leading-5 text-[var(--ink-muted)]">
            <span className={group.key === 'overdue' ? 'text-[var(--danger)]' : ''}>{group.title}</span>
            <span className="font-normal">{group.date}</span>
          </h2>
          <ul>
            {group.tasks.map((task) => (
              <li key={task.id} className="border-t border-[var(--border-soft)]">
                {editing?.id === task.id ? (
                  <form onSubmit={(e) => void handleSave(e)} className="space-y-2 py-3">
                    <input
                      type="text"
                      aria-label="Task"
                      value={editing.title}
                      onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                      className={field}
                      autoFocus
                    />
                    <Details
                      priority={editing.priority}
                      due={editing.due}
                      onPriority={(p) => setEditing({ ...editing, priority: p })}
                      onDue={(d) => setEditing({ ...editing, due: d })}
                    />
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => void handleDelete(task)} className={`${quietButton} mr-auto hover:!text-[var(--danger)]`}>
                        <Trash2 className="h-4 w-4" strokeWidth={1.6} /> Delete
                      </button>
                      <button type="button" onClick={() => setEditing(null)} className={quietButton}>
                        Cancel
                      </button>
                      <button type="submit" className={primaryButton}>
                        Save
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex items-center">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={task.done}
                      aria-label={task.title}
                      onClick={() => void onUpdate(task.id, { done: !task.done })}
                      className="-ml-[11px] grid h-[52px] w-11 shrink-0 place-items-center"
                    >
                      <CheckBox checked={task.done} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setEditing({ id: task.id, title: task.title, priority: task.priority, due: task.dueDate?.slice(0, 10) ?? '' })
                      }
                      aria-label={`Edit ${task.title}`}
                      className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-3 pl-1 text-left text-[16px] leading-6"
                    >
                      <span className={`min-w-0 flex-1 break-words ${task.done ? 'text-[var(--ink-muted)]' : ''}`}>{task.title}</span>
                      {task.priority === 'high' && !task.done && (
                        <span className="shrink-0 text-[14px] text-[var(--accent-text)]">High</span>
                      )}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Page>
  );
};
