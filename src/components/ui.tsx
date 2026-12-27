import React from 'react';
import { Check, RotateCcw, X } from 'lucide-react';

/** Small pieces shared by the screens, so controls look and measure the same everywhere. */

export const primaryButton =
  'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-[10px] bg-[var(--accent)] px-4 text-[15px] font-medium text-[var(--accent-ink)] transition-opacity hover:opacity-90 disabled:opacity-60';

export const quietButton =
  'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-[10px] px-3 text-[15px] font-medium text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]';

export const iconButton =
  'grid h-11 w-11 shrink-0 place-items-center rounded-[10px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]';

export const field =
  'w-full rounded-[10px] border border-[var(--border-soft)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)]';

/** Scrolling page used by Tasks, Notes and Settings. */
export const Page: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <main className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-[680px] px-5 pb-8 pt-[max(24px,env(safe-area-inset-top))] pc:pt-8">{children}</div>
  </main>
);

export const PageTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <h1 className="font-display text-[32px] leading-10">{children}</h1>
);

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`h-11 rounded-[10px] px-3.5 text-[15px] font-medium transition-colors ${
            value === o.id
              ? 'bg-[var(--bg-surface-soft)] text-[var(--ink-primary)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const CheckBox: React.FC<{ checked: boolean }> = ({ checked }) => (
  <span
    aria-hidden="true"
    className={`grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md ${
      checked ? 'bg-[var(--ok)] text-[var(--bg-canvas)]' : 'border-[1.5px] border-[var(--ink-muted)]'
    }`}
  >
    {checked && <Check className="h-4 w-4" strokeWidth={2.2} />}
  </span>
);

export const UndoBar: React.FC<{ title: string; onUndo: () => void; onDismiss: () => void }> = ({
  title,
  onUndo,
  onDismiss,
}) => (
  <div role="status" className="flex items-center gap-1 rounded-[14px] bg-[var(--bg-surface-soft)] py-1 pl-4 pr-1 text-[15px]">
    <span className="min-w-0 flex-1 truncate text-[var(--ink-muted)]">Deleted {title}</span>
    <button type="button" onClick={onUndo} className={quietButton}>
      <RotateCcw className="h-4 w-4" strokeWidth={1.8} /> Undo
    </button>
    <button type="button" onClick={onDismiss} className={iconButton} aria-label="Dismiss">
      <X className="h-4 w-4" strokeWidth={1.8} />
    </button>
  </div>
);
