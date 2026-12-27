import React from 'react';
import { CheckSquare, FileText, MessageSquare, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import type { DockTab } from '../types';

export const NAV_TABS: ReadonlyArray<{ id: DockTab; label: string; icon: LucideIcon }> = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'notebook', label: 'Notes', icon: FileText },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
];

interface BottomDockProps {
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
}

/** Navigation for narrow windows and phones. Wide windows use the Sidebar. */
export const BottomDock: React.FC<BottomDockProps> = ({ activeTab, onSelectTab }) => (
  <nav
    aria-label="Main"
    className="grid shrink-0 grid-cols-4 border-t border-[var(--border-soft)] pb-[env(safe-area-inset-bottom)] pc:hidden"
  >
    {NAV_TABS.map(({ id, label, icon: Icon }) => {
      const active = activeTab === id;
      return (
        <button
          key={id}
          type="button"
          onClick={() => onSelectTab(id)}
          aria-current={active ? 'page' : undefined}
          className={`flex h-16 flex-col items-center justify-center gap-1 text-[13px] font-medium leading-4 transition-colors ${
            active ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Icon className={`h-5 w-5 ${active ? 'text-[var(--accent)]' : ''}`} strokeWidth={1.6} />
          {label}
        </button>
      );
    })}
  </nav>
);
