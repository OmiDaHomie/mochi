import React from 'react';
import { Trash2 } from 'lucide-react';
import type { ChatThread } from '../types';

function formatWhen(timestamp: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes} min`;
  const then = new Date(timestamp);
  if (then.toDateString() === new Date().toDateString()) {
    return then.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  if (minutes < 60 * 24 * 6) return then.toLocaleDateString(undefined, { weekday: 'short' });
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

interface ThreadListProps {
  threads: ChatThread[];
  activeThreadId: string | null;
  onSelect: (threadId: string) => void;
  onDelete: (threadId: string) => void;
  /** Taller rows and always visible delete buttons, for fingers. */
  touch?: boolean;
}

export const ThreadList: React.FC<ThreadListProps> = ({ threads, activeThreadId, onSelect, onDelete, touch = false }) => (
  <ul className="space-y-0.5">
    {threads.map((thread) => {
      const active = thread.id === activeThreadId;
      return (
        <li
          key={thread.id}
          className={`group flex items-center rounded-lg transition-colors ${
            active ? 'bg-[var(--bg-surface-soft)]' : 'hover:bg-[var(--bg-surface-soft)]'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelect(thread.id)}
            aria-current={active ? 'true' : undefined}
            className={`flex min-w-0 flex-1 items-center gap-3 pl-3 pr-1 text-left text-[15px] ${touch ? 'h-12' : 'h-9'}`}
          >
            <span className={`min-w-0 flex-1 truncate ${active ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)]'}`}>
              {thread.title}
            </span>
            <span className={`shrink-0 text-[13px] text-[var(--ink-muted)] ${touch ? '' : 'group-focus-within:hidden group-hover:hidden'}`}>
              {formatWhen(thread.updatedAt)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onDelete(thread.id)}
            aria-label={`Delete ${thread.title}`}
            className={`mr-1 shrink-0 place-items-center rounded-md text-[var(--ink-muted)] transition-colors hover:text-[var(--danger)] ${
              touch ? 'grid h-11 w-11' : 'grid h-7 w-0 overflow-hidden focus-visible:w-7 group-focus-within:w-7 group-hover:w-7'
            }`}
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </li>
      );
    })}
  </ul>
);
