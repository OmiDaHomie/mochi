import React, { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

/** One settings row: its name and current value, with the controls underneath when opened. */
export const Fold: React.FC<{ title: string; value?: string; children: React.ReactNode }> = ({ title, value, children }) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="border-t border-[var(--border-soft)] first:border-t-0">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[16px]"
        >
          <span className="shrink-0">{title}</span>
          <span className="min-w-0 flex-1 truncate text-right text-[15px] text-[var(--ink-muted)]">{value}</span>
          <ChevronDown
            className={`h-[18px] w-[18px] shrink-0 text-[var(--ink-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
            strokeWidth={1.6}
          />
        </button>
      </h3>
      {open && (
        <div id={id} className="px-4 pb-5 pt-1">
          {children}
        </div>
      )}
    </section>
  );
};

export const FoldGroup: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="mt-6">
    <h2 className="mb-2 px-1 text-[14px] font-medium leading-5 text-[var(--ink-muted)]">{title}</h2>
    <div className="overflow-hidden rounded-[14px] border border-[var(--border-soft)] bg-[var(--bg-surface)]">{children}</div>
  </section>
);
