import React from 'react';
import { Pin } from 'lucide-react';
import type { WorkspaceNote, WorkspaceTaskItem } from '../lib/workspaceClient';
import { groupTasksByDay } from '../lib/dueDates';
import { CheckBox } from './ui';

interface TodayPanelProps {
  tasks: WorkspaceTaskItem[];
  notes: WorkspaceNote[];
  onToggleTask: (task: WorkspaceTaskItem) => void;
  onOpenTasks: () => void;
  onOpenNotes: () => void;
}

/** Overdue, today and tomorrow beside the chat, when the window is wide enough. */
export const TodayPanel: React.FC<TodayPanelProps> = ({ tasks, notes, onToggleTask, onOpenTasks, onOpenNotes }) => {
  const groups = groupTasksByDay(tasks.filter((t) => !t.done)).filter(
    (g) => g.key === 'overdue' || g.title === 'Today' || g.title === 'Tomorrow',
  );
  const note = notes.filter((n) => n.pinned).sort((a, b) => b.updatedAt - a.updatedAt)[0];

  return (
    <aside
      aria-label="Today"
      className="hidden w-[288px] shrink-0 overflow-y-auto border-l border-[var(--border-soft)] p-5 min-[1160px]:block"
    >
      <h2 className="font-display text-[22px] leading-7">
        {new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
      </h2>
      {groups.length === 0 && (
        <p className="mt-3 text-[15px] leading-[22px] text-[var(--ink-muted)]">
          Nothing due today or tomorrow.{' '}
          <button type="button" onClick={onOpenTasks} className="text-[var(--ink-primary)] underline underline-offset-4">
            Add a task
          </button>
        </p>
      )}
      {groups.map((g) => (
        <section key={g.key} className="mt-5">
          <h3 className={`mb-1 text-[14px] font-medium ${g.key === 'overdue' ? 'text-[var(--danger)]' : 'text-[var(--ink-muted)]'}`}>
            {g.title}
          </h3>
          {g.tasks.map((t) => (
            <button
              key={t.id}
              type="button"
              role="checkbox"
              aria-checked={false}
              onClick={() => onToggleTask(t)}
              className="flex min-h-10 w-full items-center gap-3 py-1.5 text-left text-[15px] leading-5"
            >
              <CheckBox checked={false} />
              <span className="min-w-0 flex-1 break-words">{t.title}</span>
              {t.priority === 'high' && <span className="text-[13px] text-[var(--accent-text)]">High</span>}
            </button>
          ))}
        </section>
      ))}
      {note && (
        <button type="button" onClick={onOpenNotes} className="mt-6 block w-full border-t border-[var(--border-soft)] pt-5 text-left">
          <span className="flex items-center gap-2 text-[14px] font-medium text-[var(--ink-muted)]">
            <Pin className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.6} /> Pinned note
          </span>
          <span className="mt-2 block break-words text-[16px] font-medium">{note.title}</span>
          {note.body && (
            <span className="mt-1 line-clamp-6 block whitespace-pre-wrap break-words text-[15px] leading-[22px] text-[var(--ink-muted)]">
              {note.body}
            </span>
          )}
        </button>
      )}
    </aside>
  );
};
