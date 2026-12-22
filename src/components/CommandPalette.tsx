import React, { useEffect, useMemo, useState } from 'react';
import { CheckSquare, FileText, MessageCircle, Play, Search, Settings, X } from 'lucide-react';
import type { DockTab } from '../types';
import type { SavedRoutineItem, WorkspaceNote, WorkspaceTaskItem } from '../lib/workspaceClient';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  notes: WorkspaceNote[];
  tasks: WorkspaceTaskItem[];
  routines: SavedRoutineItem[];
  onNavigate: (tab: DockTab) => void;
  onRunRoutine: (name: string) => void;
  onToggleLive: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  subtitle?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  notes,
  tasks,
  routines,
  onNavigate,
  onRunRoutine,
  onToggleLive,
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { id: 'tab-chat', label: 'Go to Chat', icon: <MessageCircle className="h-4 w-4" />, run: () => onNavigate('chat') },
      { id: 'tab-notes', label: 'Go to Notes & Ideas', icon: <FileText className="h-4 w-4" />, run: () => onNavigate('notebook') },
      { id: 'tab-tasks', label: 'Go to Tasks', icon: <CheckSquare className="h-4 w-4" />, run: () => onNavigate('tasks') },
      { id: 'tab-settings', label: 'Go to Settings', icon: <Settings className="h-4 w-4" />, run: () => onNavigate('settings') },
      { id: 'live-toggle', label: 'Toggle Mochi Live Bar', subtitle: 'Alt+Space', icon: <Play className="h-4 w-4" />, run: onToggleLive },
    ];
    for (const r of routines) {
      base.push({
        id: `routine-${r.id}`,
        label: `Run routine: ${r.name}`,
        subtitle: `${r.steps.length} steps`,
        icon: <Play className="h-4 w-4 text-[var(--accent)]" />,
        run: () => onRunRoutine(r.name),
      });
    }
    for (const n of notes.slice(0, 8)) {
      base.push({
        id: `note-${n.id}`,
        label: n.title,
        subtitle: n.kind === 'idea' ? 'Idea' : 'Note',
        icon: <FileText className="h-4 w-4 text-[var(--ink-muted)]" />,
        run: () => onNavigate('notebook'),
      });
    }
    for (const t of tasks.slice(0, 8)) {
      base.push({
        id: `task-${t.id}`,
        label: t.title,
        subtitle: t.done ? 'Done task' : 'Open task',
        icon: <CheckSquare className="h-4 w-4 text-[var(--ink-muted)]" />,
        run: () => onNavigate('tasks'),
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (i) => i.label.toLowerCase().includes(q) || (i.subtitle ?? '').toLowerCase().includes(q),
    );
  }, [notes, tasks, routines, query, onNavigate, onRunRoutine, onToggleLive]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-16 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[420px] rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-soft)] px-3 py-2.5">
          <Search className="h-4 w-4 text-[var(--ink-muted)]" />
          <input
            type="text"
            placeholder="Jump to tab, note, task, or routine…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && items[0]) {
                items[0].run();
                onClose();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--ink-muted)]"
            autoFocus
          />
          <button type="button" onClick={onClose} className="text-[var(--ink-muted)]" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[300px] overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <p className="px-3 py-4 text-center text-[12px] text-[var(--ink-muted)]">No matches.</p>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-[var(--bg-surface-soft)]"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  {item.icon}
                  <span className="truncate font-medium">{item.label}</span>
                </span>
                {item.subtitle && (
                  <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">{item.subtitle}</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
