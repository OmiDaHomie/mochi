import React from 'react';
import { Plus } from 'lucide-react';
import type { ChatThread, DockTab } from '../types';
import { BRAND } from '../brand';
import { NAV_TABS } from './BottomDock';
import { MuseAvatar, type MascotState } from './MuseAvatar';
import { ThreadList } from './ThreadList';

interface SidebarProps {
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  threads: ChatThread[];
  activeThreadId: string;
  onSelectThread: (threadId: string) => void;
  onNewChat: () => void;
  onDeleteThread: (threadId: string) => void;
  mascotState: MascotState;
  connected: boolean;
}

/** Navigation and chats, always visible in a PC-sized window. */
export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  threads,
  activeThreadId,
  onSelectThread,
  onNewChat,
  onDeleteThread,
  mascotState,
  connected,
}) => (
  <aside className="hidden w-[248px] shrink-0 flex-col bg-[var(--bg-sunken)] px-3 py-4 pc:flex">
    <div className="flex h-11 items-center gap-3 px-2">
      <MuseAvatar scale={1.5} state={mascotState} className="-translate-y-[3px]" />
      <span className="font-display text-[20px] font-medium">{BRAND.name}</span>
    </div>

    <nav aria-label="Main" className="mt-6 space-y-0.5">
      {NAV_TABS.map(({ id, label, icon: Icon }) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            aria-current={active ? 'page' : undefined}
            className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-[15px] font-medium transition-colors ${
              active
                ? 'bg-[var(--bg-surface-soft)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Icon className={`h-[18px] w-[18px] ${active ? 'text-[var(--accent)]' : ''}`} strokeWidth={1.6} />
            {label}
          </button>
        );
      })}
    </nav>

    <div className="mt-6 flex items-center justify-between pl-3 pr-1 text-[14px] text-[var(--ink-muted)]">
      Chats
      <button
        type="button"
        onClick={onNewChat}
        aria-label="New chat"
        title="New chat"
        className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]"
      >
        <Plus className="h-[18px] w-[18px]" strokeWidth={1.6} />
      </button>
    </div>
    <div className="mt-1 min-h-0 flex-1 overflow-y-auto">
      <ThreadList
        threads={threads}
        activeThreadId={activeTab === 'chat' ? activeThreadId : null}
        onSelect={onSelectThread}
        onDelete={onDeleteThread}
      />
    </div>

    <p className="flex items-center gap-2 px-3 pt-4 text-[14px] text-[var(--ink-muted)]">
      <span className={`h-2 w-2 rounded-full ${connected ? 'bg-[var(--ok)]' : 'bg-[var(--danger)]'}`} />
      {connected ? BRAND.tagline : 'Home PC offline'}
    </p>
  </aside>
);
