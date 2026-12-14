import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowUp,
  Square,
  Plus,
  Target,
  Clock,
  Globe,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { ContextAttachment, ContextIntent } from './types';
import { IS_EXTENSION } from '../../constants';
import { cn } from '../../lib/utils';

interface ChatComposerProps {
  isGenerating: boolean;
  topSiteSummary: string;
  activeGoal?: string;
  onSend: (text: string, attachment?: ContextAttachment) => void;
  onStop: () => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  isGenerating,
  topSiteSummary,
  activeGoal,
  onSend,
  onStop,
}) => {
  const [value, setValue] = useState('');
  const [attachment, setAttachment] = useState<ContextAttachment | undefined>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const lastPrewarmAtRef = useRef<number>(0);

  const triggerGuardianPrewarm = () => {
    if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const now = Date.now();
    if (now - lastPrewarmAtRef.current < 20_000) return;
    lastPrewarmAtRef.current = now;
    try {
      chrome.runtime.sendMessage({ type: 'PREWARM_GUARDIAN_AI' }, () => {
        void chrome.runtime?.lastError;
      });
    } catch {
      // Ignore messaging errors
    }
  };

  // Auto-resize textarea cleanly up to 120px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  const canSend = value.trim().length > 0 && !isGenerating;

  const handleSubmit = () => {
    if (!canSend) return;
    onSend(value, attachment);
    setValue('');
    setAttachment(undefined);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const attachContext = (intent: ContextIntent) => {
    if (intent === 'goal') {
      setAttachment({
        id: 'ctx_goal',
        intent: 'goal',
        label: 'Focus goal',
        detail: activeGoal || 'New session intent',
      });
    } else if (intent === 'urgent') {
      setAttachment({
        id: 'ctx_urgent',
        intent: 'urgent',
        label: 'Urgent request',
        detail: 'Time-boxed access',
      });
    } else {
      setAttachment({
        id: 'ctx_sites',
        intent: 'site-context',
        label: 'Browsing context',
        detail: topSiteSummary,
      });
    }
    setMenuOpen(false);
    textareaRef.current?.focus();
  };

  return (
    <div className="shrink-0 px-3 pt-2 pb-3 bg-gradient-to-t from-slate-100 via-slate-100/95 to-transparent dark:from-zinc-950 dark:via-zinc-950/95">
      <div className="rounded-[22px] bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 shadow-sm focus-within:border-emerald-500/50 dark:focus-within:border-emerald-500/45 focus-within:ring-2 focus-within:ring-emerald-500/10 transition-all">
        {/* Optional attached context banner inside composer */}
        <AnimatePresence initial={false}>
          {attachment && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.14 }}
              className="overflow-hidden border-b border-slate-100 dark:border-zinc-800/80"
            >
              <div className="px-3.5 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                <div className="flex items-center gap-1.5 min-w-0 text-slate-600 dark:text-zinc-300">
                  {attachment.intent === 'goal' ? (
                    <Target size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : attachment.intent === 'urgent' ? (
                    <Clock size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  ) : (
                    <Globe size={12} className="text-slate-500 dark:text-zinc-400 shrink-0" />
                  )}
                  <span className="font-semibold text-slate-700 dark:text-zinc-200 shrink-0">
                    {attachment.label}
                  </span>
                  <span className="text-slate-300 dark:text-zinc-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="truncate text-slate-500 dark:text-zinc-400">
                    {attachment.detail}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachment(undefined)}
                  aria-label="Remove attached context"
                  className="w-5 h-5 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors shrink-0 cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Textarea */}
        <div className="px-3.5 pt-2.5 pb-1">
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onFocus={triggerGuardianPrewarm}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Share your goal, context, or ask Guardian…"
            aria-label="Message Guardian AI"
            className="w-full bg-transparent text-[13.5px] leading-relaxed text-slate-800 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 outline-none resize-none max-h-[120px] custom-thin-scrollbar"
          />
        </div>

        {/* Bottom controls row */}
        <div className="px-2 pb-2 pt-0.5 flex items-center justify-between gap-2">
          {/* Left: Add context popover */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Add focus context"
              aria-expanded={menuOpen}
              title="Add context"
              className={cn(
                'w-8 h-8 rounded-xl flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40',
                menuOpen
                  ? 'bg-slate-200/80 dark:bg-zinc-800 text-slate-800 dark:text-zinc-100'
                  : 'text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800/80'
              )}
            >
              <Plus
                size={17}
                className={cn('transition-transform duration-150', menuOpen && 'rotate-45')}
              />
            </button>

            <AnimatePresence>
              {menuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute left-0 bottom-full mb-2 w-56 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 shadow-xl shadow-slate-900/5 dark:shadow-black/40 p-1.5 z-50"
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                    Attach context
                  </div>

                  <button
                    type="button"
                    onClick={() => attachContext('goal')}
                    className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-100/80 dark:hover:bg-zinc-800/70 transition-colors flex items-center gap-2.5 cursor-pointer"
                  >
                    <Target size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-slate-800 dark:text-zinc-100">
                        Session goal
                      </div>
                      <div className="text-[11px] text-slate-400 dark:text-zinc-500 truncate">
                        Define what you want to finish
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => attachContext('urgent')}
                    className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-100/80 dark:hover:bg-zinc-800/70 transition-colors flex items-center gap-2.5 cursor-pointer"
                  >
                    <Clock size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-slate-800 dark:text-zinc-100">
                        Urgent exception
                      </div>
                      <div className="text-[11px] text-slate-400 dark:text-zinc-500 truncate">
                        Request a short, purposeful pass
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => attachContext('site-context')}
                    className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-100/80 dark:hover:bg-zinc-800/70 transition-colors flex items-center gap-2.5 cursor-pointer"
                  >
                    <Globe size={14} className="text-slate-500 dark:text-zinc-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-slate-800 dark:text-zinc-100">
                        Today&apos;s browsing
                      </div>
                      <div className="text-[11px] text-slate-400 dark:text-zinc-500 truncate">
                        {topSiteSummary}
                      </div>
                    </div>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Right: Send / Stop button */}
          {isGenerating ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop generating"
              title="Stop"
              className="w-8 h-8 rounded-xl bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
            >
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!canSend}
              aria-label="Send message"
              title="Send"
              className={cn(
                'w-8 h-8 rounded-xl flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40',
                canSend
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs active:scale-95 cursor-pointer'
                  : 'bg-slate-100 dark:bg-zinc-800 text-slate-300 dark:text-zinc-600 cursor-not-allowed'
              )}
            >
              <ArrowUp size={16} strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
