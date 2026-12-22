import React, { useMemo, useState } from 'react';
import { Check, CheckSquare, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { WorkspaceTaskItem, WorkspaceTaskPriority } from '../lib/workspaceClient';

interface TasksViewProps {
  tasks: WorkspaceTaskItem[];
  onCreate: (input: { title: string; priority: WorkspaceTaskPriority; dueDate: string | null }) => Promise<void>;
  onUpdate: (
    id: string,
    patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>,
  ) => Promise<void>;
  onDelete: (task: WorkspaceTaskItem) => Promise<void>;
  onUndoDelete: (task: WorkspaceTaskItem) => Promise<void>;
}

const PRIORITY_DOT: Record<WorkspaceTaskPriority, string> = {
  high: 'bg-[var(--danger)]',
  med: 'bg-[var(--accent)]',
  low: 'bg-[var(--ok)]',
};

export const TasksView: React.FC<TasksViewProps> = ({
  tasks,
  onCreate,
  onUpdate,
  onDelete,
  onUndoDelete,
}) => {
  const [filter, setFilter] = useState<'open' | 'done' | 'all'>('open');
  const [quickTitle, setQuickTitle] = useState('');
  const [quickPriority, setQuickPriority] = useState<WorkspaceTaskPriority>('med');
  const [quickDue, setQuickDue] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [deletedUndo, setDeletedUndo] = useState<WorkspaceTaskItem | null>(null);

  const visible = useMemo(() => {
    if (filter === 'open') return tasks.filter((t) => !t.done);
    if (filter === 'done') return tasks.filter((t) => t.done);
    return tasks;
  }, [tasks, filter]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTitle.trim()) return;
    await onCreate({
      title: quickTitle.trim(),
      priority: quickPriority,
      dueDate: quickDue.trim() || null,
    });
    setQuickTitle('');
    setQuickDue('');
  };

  const handleSaveEdit = async (id: string) => {
    if (!editTitle.trim()) return;
    await onUpdate(id, { title: editTitle.trim() });
    setEditingId(null);
  };

  const handleDelete = async (task: WorkspaceTaskItem) => {
    setDeletedUndo(task);
    await onDelete(task);
  };

  const openCount = tasks.filter((t) => !t.done).length;

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-y-auto px-4 pt-4 pb-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckSquare className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-[16px] font-bold tracking-tight">Tasks</h2>
          <span className="rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-muted)]">
            {openCount} open
          </span>
        </div>
      </div>

      {/* Quick-add bar */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-2.5 space-y-2 shadow-[var(--shadow-clay)]"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Add a task and hit Enter…"
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            className="min-w-0 flex-1 bg-transparent px-1.5 py-1 text-[13px] outline-none placeholder:text-[var(--ink-muted)]"
          />
          <button
            type="submit"
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[12px] font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1">
            {(['low', 'med', 'high'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setQuickPriority(p)}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize ${
                  quickPriority === p
                    ? 'bg-[var(--bg-surface-soft)] text-[var(--ink-primary)] border border-[var(--border-soft)]'
                    : 'text-[var(--ink-muted)]'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[p]}`} />
                {p}
              </button>
            ))}
          </div>
          <input
            type="date"
            value={quickDue}
            onChange={(e) => setQuickDue(e.target.value)}
            className="rounded-lg border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)] outline-none"
          />
        </div>
      </form>

      {/* Filter pills */}
      <div className="flex items-center gap-1.5">
        {(['open', 'done', 'all'] as const).map((tab) => {
          const active = filter === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-full px-3 py-1 text-[11.5px] font-semibold capitalize transition-colors ${
                active
                  ? 'bg-[var(--accent)]/18 text-[var(--accent)] border border-[var(--accent)]/40'
                  : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)] border border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              {tab}
            </button>
          );
        })}
      </div>

      {/* Undo toast */}
      {deletedUndo && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-3 py-2 text-[12px]">
          <span className="truncate text-[var(--ink-muted)]">Deleted “{deletedUndo.title}”</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const t = deletedUndo;
                setDeletedUndo(null);
                void onUndoDelete(t);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)]/15 px-2 py-1 text-[11px] font-semibold text-[var(--accent)]"
            >
              <RotateCcw className="h-3 w-3" /> Undo
            </button>
            <button
              type="button"
              onClick={() => setDeletedUndo(null)}
              className="p-0.5 text-[var(--ink-muted)]"
              aria-label="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* List */}
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-soft)] px-4 py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
          No {filter} tasks.
        </div>
      ) : (
        <div className="space-y-1.5">
          {visible.map((task) => {
            const isEditing = editingId === task.id;
            return (
              <div
                key={task.id}
                className="flex items-center gap-2.5 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-3 py-2.5 shadow-sm"
              >
                <button
                  type="button"
                  onClick={() => void onUpdate(task.id, { done: !task.done })}
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                    task.done
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border-soft)] bg-[var(--bg-surface-soft)]'
                  }`}
                  aria-label={task.done ? 'Mark undone' : 'Mark done'}
                >
                  {task.done && <Check className="h-3.5 w-3.5" />}
                </button>

                <span className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[task.priority]}`} />

                {isEditing ? (
                  <form
                    className="flex flex-1 items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveEdit(task.id);
                    }}
                  >
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-[var(--accent)] bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[13px] outline-none"
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-[var(--accent)] px-2 py-0.5 text-[11px] font-semibold text-white"
                    >
                      Save
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(task.id);
                      setEditTitle(task.title);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p
                      className={`truncate text-[13px] font-medium ${
                        task.done ? 'line-through text-[var(--ink-muted)]' : 'text-[var(--ink-primary)]'
                      }`}
                    >
                      {task.title}
                    </p>
                    {task.dueDate && (
                      <p className="text-[10.5px] text-[var(--ink-muted)]">Due {task.dueDate}</p>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleDelete(task)}
                  className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  title="Delete"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
