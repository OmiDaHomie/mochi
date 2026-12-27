import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Plus, X } from 'lucide-react';
import type { ChatThread } from '../types';
import { ThreadList } from './ThreadList';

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

/** The chat list on phones and narrow windows. */
export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({
  open,
  threads,
  activeThreadId,
  localHistoryEnabled,
  onClose,
  onSelectThread,
  onNewChat,
  onDeleteThread,
}) => (
  <AnimatePresence>
    {open && (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        className="fixed inset-0 z-50 flex bg-black/50 pc:hidden"
        onClick={onClose}
      >
        <motion.aside
          initial={{ x: '-100%' }}
          animate={{ x: 0 }}
          exit={{ x: '-100%' }}
          transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
          onClick={(e) => e.stopPropagation()}
          aria-label="Chats"
          className="flex h-full w-[84%] max-w-[320px] flex-col bg-[var(--bg-canvas)] pt-[env(safe-area-inset-top)]"
        >
          <div className="flex items-center justify-between py-4 pl-5 pr-2">
            <h2 className="font-display text-[24px] leading-8">Chats</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid h-11 w-11 place-items-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-5 w-5" strokeWidth={1.6} />
            </button>
          </div>

          <div className="px-5 pb-4">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                onClose();
              }}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-[var(--accent)] text-[16px] font-medium text-[var(--accent-ink)] transition-opacity hover:opacity-90"
            >
              <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
              New chat
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2">
            <ThreadList
              touch
              threads={threads}
              activeThreadId={activeThreadId}
              onSelect={(id) => {
                onSelectThread(id);
                onClose();
              }}
              onDelete={onDeleteThread}
            />
          </div>

          <p className="px-5 py-4 text-[14px] text-[var(--ink-muted)]">
            {localHistoryEnabled ? 'Chats are saved on this device' : 'Chat history is off'}
          </p>
        </motion.aside>
      </motion.div>
    )}
  </AnimatePresence>
);
