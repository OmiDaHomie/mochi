import React from 'react';
import { MessageCircle, FileText, CheckSquare, Settings } from 'lucide-react';
import type { DockTab } from '../types';

interface BottomDockProps {
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  host: string;
  connected?: boolean;
}

function extractHostIp(host: string): string {
  try {
    const cleaned = host.includes('://') ? host : `http://${host}`;
    const url = new URL(cleaned);
    return url.hostname || host;
  } catch {
    return host.replace(/^https?:\/\//, '').split(':')[0] || '127.0.0.1:8787';
  }
}

const TABS: Array<{ id: DockTab; label: string; renderIcon: () => React.ReactNode }> = [
  {
    id: 'chat',
    label: 'Chat',
    renderIcon: () => <MessageCircle className="h-[19px] w-[19px]" strokeWidth={1.9} />,
  },
  {
    id: 'notebook',
    label: 'Notes',
    renderIcon: () => <FileText className="h-[18px] w-[18px]" strokeWidth={1.9} />,
  },
  {
    id: 'tasks',
    label: 'Tasks',
    renderIcon: () => <CheckSquare className="h-[18px] w-[18px]" strokeWidth={1.9} />,
  },
  {
    id: 'settings',
    label: 'Settings',
    renderIcon: () => <Settings className="h-[18px] w-[18px]" strokeWidth={1.9} />,
  },
];

export const BottomDock: React.FC<BottomDockProps> = ({
  activeTab,
  onSelectTab,
  host,
  connected = true,
}) => {
  const hostIp = extractHostIp(host);

  return (
    <div className="px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <nav
        aria-label="Primary navigation"
        className="mochi-glass mx-auto flex items-center justify-between gap-1 rounded-[22px] p-1.5 shadow-[var(--shadow-clay)] border border-[var(--border-soft)]"
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              aria-label={tab.label}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-[14px] py-2 px-1 transition-all duration-150 ${
                isActive
                  ? 'bg-[var(--accent)]/15 text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)] active:scale-95'
              }`}
            >
              {tab.renderIcon()}
              <span className="text-[10px] font-bold tracking-[0.02em] leading-none">
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>

      <p className="mt-2 flex items-center justify-center gap-1.5 text-[11px] font-medium text-[var(--ink-muted)] opacity-80 tracking-[0.02em] select-none">
        <span
          className={`inline-block h-1.5 w-1.5 rounded-full ${
            connected ? 'bg-[var(--ok)]' : 'bg-[var(--danger)]'
          }`}
        />
        <span>{connected ? 'Home PC · everything stays here' : `Offline · ${hostIp}`}</span>
      </p>
    </div>
  );
};
