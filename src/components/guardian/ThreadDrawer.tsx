import React, { useState, useMemo, useEffect } from 'react';
import { X, Search, SquarePen, Trash2, MessageSquare } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { ChatThread } from './types';
import { cn } from '../../lib/utils';

interface ThreadDrawerProps {
  isOpen: boolean;
  threads: ChatThread[];
  activeThreadId: string;
  onClose: () => void;
  onSelectThread: (id: string) => void;
  onCreateThread: () => void;
  onDeleteThread: (id: string) => void;
}

function formatShortTime(ts: number): string {
  const now = new Date();
  const d = new Date(ts);
  const sameDay =
    now.getFullYear() === d.getFullYear() &&
    now.getMonth() === d.getMonth() &&
    now.getDate() === d.getDate();

  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const ThreadDrawer: React.FC<ThreadDrawerProps> = ({
  isOpen,
  threads,
  activeThreadId,
  onClose,
  onSelectThread,
  onCreateThread,
  onDeleteThread,
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [threads, query]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="absolute inset-0 z-40 flex">
          {/* Scrim */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-900/20 dark:bg-black/55 backdrop-blur-[2px]"
          />

          {/* Drawer Sheet */}
          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            aria-label="Conversation history"
            className="relative w-[82%] max-w-[300px] h-full bg-white dark:bg-zinc-950 border-r border-slate-200 dark:border-zinc-800 shadow-2xl flex flex-col z-10"
          >
            {/* Header */}
            <div className="px-4 h-12 flex items-center justify-between border-b border-slate-100 dark:border-zinc-800/80 shrink-0">
              <span className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100">
                Conversations
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close conversation history"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* New Chat + Search */}
            <div className="p-3 space-y-2.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  onCreateThread();
                  onClose();
                }}
                className="w-full h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-900 text-[12.5px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <SquarePen size={14} />
                <span>New conversation</span>
              </button>

              <div className="relative">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500 pointer-events-none"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search chats…"
                  className="w-full h-9 pl-8.5 pr-3 rounded-xl bg-slate-100/80 dark:bg-zinc-900 border border-transparent focus:border-slate-300 dark:focus:border-zinc-700 text-[12.5px] text-slate-800 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 outline-none transition-colors"
                />
              </div>
            </div>

            {/* List */}
            <div className="flex-1 overflow-y-auto custom-thin-scrollbar px-2 pb-4 space-y-1">
              {filteredThreads.length === 0 ? (
                <div className="py-10 px-4 text-center">
                  <p className="text-xs text-slate-400 dark:text-zinc-500">
                    No matching conversations
                  </p>
                </div>
              ) : (
                filteredThreads.map((thread) => {
                  const isActive = thread.id === activeThreadId;
                  const msgCount = thread.messages.length;
                  return (
                    <div
                      key={thread.id}
                      className={cn(
                        'group relative flex items-center gap-2 rounded-xl px-2.5 py-2 transition-colors',
                        isActive
                          ? 'bg-emerald-50/80 dark:bg-emerald-500/10'
                          : 'hover:bg-slate-100/80 dark:hover:bg-zinc-900'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectThread(thread.id);
                          onClose();
                        }}
                        className="flex-1 min-w-0 text-left flex items-start gap-2.5 cursor-pointer"
                      >
                        <MessageSquare
                          size={14}
                          className={cn(
                            'mt-0.5 shrink-0',
                            isActive
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400 dark:text-zinc-500'
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className={cn(
                              'text-[12.5px] font-medium truncate',
                              isActive
                                ? 'text-emerald-800 dark:text-emerald-300 font-semibold'
                                : 'text-slate-700 dark:text-zinc-200'
                            )}
                          >
                            {thread.title}
                          </div>
                          <div className="text-[11px] text-slate-400 dark:text-zinc-500 mt-0.5 flex items-center gap-1.5 tabular-nums">
                            <span>{formatShortTime(thread.updatedAt)}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {msgCount === 0
                                ? 'Empty'
                                : `${msgCount} ${msgCount === 1 ? 'message' : 'messages'}`}
                            </span>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteThread(thread.id);
                        }}
                        aria-label={`Delete ${thread.title}`}
                        title="Delete conversation"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all shrink-0 cursor-pointer"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
};
