import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Plus, Trash2, X, MessageSquare, HardDrive } from 'lucide-react';
import type { ChatThread } from '../types';
import { BRAND } from '../brand';
import { MuseAvatar } from './MuseAvatar';

interface SidebarDrawerProps {
  open: boolean;
  threads: ChatThread[];
  activeThreadId: string;
  localHistoryEnabled: boolean;
  onClose: () => void;
  onSelectThread: (threadId: string) => void;
  onNewChat: () => void;
  onDeleteThread: (threadId: string) => void;
}

function formatRelativeTime(timestamp: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({
  open,
  threads,
  activeThreadId,
  localHistoryEnabled,
  onClose,
  onSelectThread,
  onNewChat,
  onDeleteThread,
}) => {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 flex bg-black/30 backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            aria-label="Local chat threads"
            className="flex h-full w-[82%] max-w-[310px] flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)] shadow-2xl border-r border-[var(--border-soft)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 pt-5 pb-3">
              <div className="flex items-center gap-2.5">
                <MuseAvatar size={34} />
                <div>
                  <h2 className="font-display text-[16px] font-semibold text-[var(--ink-primary)] leading-tight">
                    {BRAND.name}
                  </h2>
                  <p className="text-[11px] font-medium text-[var(--ink-muted)]">
                    {threads.length} local {threads.length === 1 ? 'chat' : 'chats'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close sidebar"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-clay-sm)] border border-[var(--border-soft)] hover:bg-[var(--bg-surface-soft)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* New Chat button */}
            <div className="px-4 pb-3">
              <button
                type="button"
                onClick={() => {
                  onNewChat();
                  onClose();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] py-2.5 text-[13.5px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:opacity-95 active:scale-[0.99]"
              >
                <Plus className="h-4 w-4" strokeWidth={2.2} />
                New Chat
              </button>
            </div>

            {/* Thread list */}
            <div className="flex-1 overflow-y-auto px-3 py-1 space-y-1">
              {threads.map((thread) => {
                const isActive = thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    className={`group flex items-center gap-2 rounded-2xl px-3 py-2.5 transition ${
                      isActive
                        ? 'mochi-clay'
                        : 'hover:bg-[var(--bg-surface-soft)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectThread(thread.id);
                        onClose();
                      }}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                    >
                      <MessageSquare
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          isActive ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                          {thread.title}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)]">
                          {thread.messages.length} msgs • {formatRelativeTime(thread.updatedAt)}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteThread(thread.id);
                      }}
                      aria-label={`Delete ${thread.title}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] opacity-75 transition hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Footer */}
            <div className="border-t border-[var(--border-soft)] px-4 py-3 text-[11.5px] text-[var(--ink-muted)] flex items-center gap-2">
              <HardDrive className="h-3.5 w-3.5 shrink-0" />
              <span>
                {localHistoryEnabled
                  ? 'Saved locally on this device'
                  : 'Ephemeral mode (history paused)'}
              </span>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
