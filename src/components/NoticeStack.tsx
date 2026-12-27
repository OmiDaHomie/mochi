import React from 'react';
import { Bell, X } from 'lucide-react';
import { iconButton } from './ui';

export interface Notice {
  id: string;
  title: string;
  message: string;
}

/** Reminders and other things Mochi says by itself. They stay until dismissed, so none is missed. */
export const NoticeStack: React.FC<{ notices: Notice[]; onDismiss: (id: string) => void }> = ({ notices, onDismiss }) =>
  notices.length === 0 ? null : (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-0 top-[max(12px,env(safe-area-inset-top))] z-40 flex flex-col items-center gap-2 px-4"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          className="pointer-events-auto flex w-full max-w-[420px] items-start gap-3 rounded-[14px] border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] py-1 pl-4 pr-1 shadow-[var(--shadow-pop)]"
        >
          <Bell className="mt-3 h-5 w-5 shrink-0 text-[var(--accent)]" strokeWidth={1.6} />
          <div className="min-w-0 flex-1 py-2.5">
            <p className="text-[14px] leading-5 text-[var(--ink-muted)]">{n.title}</p>
            <p className="break-words text-[16px] leading-6">{n.message}</p>
          </div>
          <button type="button" onClick={() => onDismiss(n.id)} className={iconButton} aria-label={`Dismiss ${n.message}`}>
            <X className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>
      ))}
    </div>
  );
