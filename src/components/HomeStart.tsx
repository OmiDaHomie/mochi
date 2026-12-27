import React from 'react';
import { CheckSquare, FolderSearch, Monitor, PenLine, type LucideIcon } from 'lucide-react';
import type { WorkspaceTaskItem } from '../lib/workspaceClient';
import { BRAND } from '../brand';
import { MuseAvatar, type MascotState } from './MuseAvatar';

interface HomeStartProps {
  mascotState: MascotState;
  dueTasks: WorkspaceTaskItem[];
  /** PC suggestions only work through the agent server. */
  pcAvailable: boolean;
  disabled: boolean;
  onSend: (text: string) => void;
  /** Puts the start of a message in the box for the person to finish. */
  onPrefill: (text: string) => void;
}

/** What an empty chat shows. */
export const HomeStart: React.FC<HomeStartProps> = ({ mascotState, dueTasks, pcAvailable, disabled, onSend, onPrefill }) => {
  const ideas: Array<{ icon: LucideIcon; label: string; note?: string; run: () => void }> = [
    dueTasks.length > 0
      ? {
          icon: CheckSquare,
          label: 'Plan today around my tasks',
          note: `${dueTasks.length} due`,
          // The model cannot look tasks up itself, so the list goes with the question.
          run: () => onSend(`Help me plan today around these tasks:\n${dueTasks.map((t) => `- ${t.title}`).join('\n')}`),
        }
      : { icon: CheckSquare, label: 'Plan my day', run: () => onPrefill('Help me plan today. I need to ') },
    ...(pcAvailable
      ? [
          { icon: Monitor, label: 'See what is open on my PC', run: () => onSend('What windows are open on my PC?') },
          { icon: FolderSearch, label: 'Find a file on my PC', run: () => onPrefill('Find the file called ') },
        ]
      : [{ icon: PenLine, label: 'Write a message', run: () => onPrefill('Write a short message to ') }]),
  ];

  return (
    <div className="flex min-h-full flex-col items-center justify-end pc:justify-center">
      <MuseAvatar scale={8} state={mascotState} className="mt-24 [@media(max-height:700px)]:hidden" />
      <h1 className="mt-8 text-center font-display text-[32px] leading-10">{BRAND.tagline}</h1>
      <ul className="mb-2 mt-6 w-full max-w-[440px] divide-y divide-[var(--border-soft)] border-t border-[var(--border-soft)]">
        {ideas.map(({ icon: Icon, label, note, run }) => (
          <li key={label}>
            <button
              type="button"
              disabled={disabled}
              onClick={run}
              className="flex min-h-[52px] w-full items-center gap-3 px-1 text-left text-[16px] transition-colors hover:text-[var(--accent)] disabled:opacity-60"
            >
              <Icon className="h-[18px] w-[18px] shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />
              <span className="flex-1">{label}</span>
              {note && <span className="text-[14px] text-[var(--ink-muted)]">{note}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
