import React, { useState, useRef, useEffect } from 'react';
import {
  PanelLeft,
  SquarePen,
  ChevronDown,
  Check,
  Target,
  X,
  Pencil,
  Lock,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { GuardianMode } from './types';
import { cn } from '../../lib/utils';

export interface LiveSessionBannerInfo {
  isActive: boolean;
  goal: string;
  endsAt: number;
  strictMode: boolean;
}

interface ChatHeaderProps {
  mode: GuardianMode;
  pinnedGoal?: string;
  liveSessionInfo?: LiveSessionBannerInfo | null;
  threadCount: number;
  onOpenDrawer: () => void;
  onNewChat: () => void;
  onChangeMode: (mode: GuardianMode) => void;
  onClearGoal: () => void;
  onExtendSession?: () => void;
  onUpdateGoal?: (goal: string) => void;
  onEndSession?: () => void;
}

function formatRemainingTime(endsAt: number): string {
  const totalSec = Math.max(0, Math.floor((endsAt - Date.now()) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const SessionCountdown: React.FC<{ endsAt: number }> = ({ endsAt }) => {
  const [label, setLabel] = useState(() => formatRemainingTime(endsAt));

  useEffect(() => {
    setLabel(formatRemainingTime(endsAt));
    const timer = window.setInterval(() => {
      setLabel(formatRemainingTime(endsAt));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  return (
    <span className="font-mono text-[11px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 px-1.5 py-0.5 rounded-md shrink-0">
      {label}
    </span>
  );
};

const MODE_OPTIONS: {
  id: GuardianMode;
  label: string;
  description: string;
}[] = [
  {
    id: 'balanced',
    label: 'Balanced',
    description: 'Allows purposeful work detours and pauses mindless feeds.',
  },
  {
    id: 'strict',
    label: 'Strict',
    description: 'High threshold for exceptions; keeps focus tightly protected.',
  },
  {
    id: 'gentle',
    label: 'Gentle',
    description: 'Light check-ins and reflective nudges before intervening.',
  },
];

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  mode,
  pinnedGoal,
  liveSessionInfo,
  threadCount,
  onOpenDrawer,
  onNewChat,
  onChangeMode,
  onClearGoal,
  onExtendSession,
  onUpdateGoal,
  onEndSession,
}) => {
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModeMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [modeMenuOpen]);

  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  return (
    <div className="shrink-0 bg-slate-50/90 dark:bg-zinc-950/90 backdrop-blur-md border-b border-slate-200/80 dark:border-zinc-800/80 z-20">
      <div className="h-12 px-3 flex items-center justify-between gap-2">
        {/* Left: History Drawer + Mode */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpenDrawer}
            aria-label={`Open conversation history (${threadCount})`}
            title="Conversations"
            className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
          >
            <PanelLeft size={18} strokeWidth={1.9} />
          </button>

          <div className="min-w-0 flex-1 flex items-center">
            {/* Mode selector */}
            <div className="relative shrink-0" ref={menuRef}>
              <button
                type="button"
                onClick={() => setModeMenuOpen((v) => !v)}
                aria-expanded={modeMenuOpen}
                aria-haspopup="listbox"
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[12px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
              >
                <span>{activeModeMeta.label}</span>
                <ChevronDown
                  size={12}
                  className={cn(
                    'transition-transform duration-150',
                    modeMenuOpen && 'rotate-180'
                  )}
                />
              </button>

              <AnimatePresence>
                {modeMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 4, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                    role="listbox"
                    className="absolute left-0 top-full mt-1.5 w-60 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 shadow-xl shadow-slate-900/5 dark:shadow-black/40 p-1.5 z-50"
                  >
                    <div className="px-2.5 py-1.5">
                      <div className="text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                        Coaching tone
                      </div>
                      <div className="text-[10px] text-slate-400/80 dark:text-zinc-500 leading-tight mt-0.5">
                        Shapes reply style (does not change Strict Mode)
                      </div>
                    </div>
                    {MODE_OPTIONS.map((option) => {
                      const selected = option.id === mode;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onChangeMode(option.id);
                            setModeMenuOpen(false);
                          }}
                          className={cn(
                            'w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer',
                            selected
                              ? 'bg-emerald-50/80 dark:bg-emerald-500/10'
                              : 'hover:bg-slate-100/80 dark:hover:bg-zinc-800/70'
                          )}
                        >
                          <div className="min-w-0">
                            <div
                              className={cn(
                                'text-[12.5px] font-semibold',
                                selected
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-700 dark:text-zinc-200'
                              )}
                            >
                              {option.label}
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-snug mt-0.5">
                              {option.description}
                            </p>
                          </div>
                          {selected && (
                            <Check
                              size={14}
                              className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5"
                            />
                          )}
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* Right: New Chat */}
        <button
          type="button"
          onClick={onNewChat}
          aria-label="Start new conversation"
          title="New conversation"
          className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
        >
          <SquarePen size={17} strokeWidth={1.9} />
        </button>
      </div>

      {/* Live Session Controls OR Manual Pinned Goal Strip */}
      <AnimatePresence initial={false}>
        {liveSessionInfo?.isActive ? (
          <motion.div
            key="live-session-strip"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden border-t border-slate-200/70 dark:border-zinc-800/70"
          >
            <div className="px-3 py-2 bg-emerald-50/45 dark:bg-emerald-500/[0.06] space-y-1.5">
              {isEditingGoal ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cleaned = goalDraft.trim();
                    if (cleaned) {
                      onUpdateGoal?.(cleaned);
                    }
                    setIsEditingGoal(false);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={goalDraft}
                    onChange={(e) => setGoalDraft(e.target.value)}
                    autoFocus
                    maxLength={200}
                    placeholder="Update focus goal..."
                    className="flex-1 min-w-0 h-7 px-2 rounded-lg bg-white dark:bg-zinc-900 border border-emerald-500/40 text-[12px] text-slate-800 dark:text-zinc-100 outline-none"
                  />
                  <button
                    type="submit"
                    className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingGoal(false)}
                    className="h-7 px-2 rounded-lg text-[11px] text-slate-500 hover:bg-slate-200/60 dark:text-zinc-400 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <Target size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="text-[11.5px] text-slate-700 dark:text-zinc-200 truncate font-medium">
                      {liveSessionInfo.goal}
                    </span>
                    {liveSessionInfo.strictMode && (
                      <span
                        title="Strict Mode active"
                        className="inline-flex items-center text-amber-600 dark:text-amber-400 shrink-0"
                      >
                        <Lock size={11} />
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <SessionCountdown endsAt={liveSessionInfo.endsAt} />
                    <button
                      type="button"
                      onClick={() => {
                        setGoalDraft(liveSessionInfo.goal);
                        setIsEditingGoal(true);
                      }}
                      title="Edit focus goal"
                      aria-label="Edit focus goal"
                      className="h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-slate-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={onExtendSession}
                      title="Add 10 minutes"
                      className="h-6 px-1.5 rounded-md text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 transition-colors cursor-pointer"
                    >
                      +10m
                    </button>
                    <button
                      type="button"
                      onClick={onEndSession}
                      title={
                        liveSessionInfo.strictMode
                          ? 'Ask Guardian AI to end Strict Mode session'
                          : 'End focus session'
                      }
                      className="h-6 px-1.5 rounded-md text-[10.5px] font-semibold text-slate-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    >
                      {liveSessionInfo.strictMode ? 'Ask End' : 'End'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          pinnedGoal && (
            <motion.div
              key="pinned-goal-strip"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden border-t border-slate-200/70 dark:border-zinc-800/70"
            >
              <div className="px-4 py-2 flex items-center justify-between gap-2 bg-emerald-50/45 dark:bg-emerald-500/[0.06]">
                <div className="flex items-center gap-2 min-w-0">
                  <Target size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-[11.5px] text-slate-600 dark:text-zinc-300 truncate">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400 mr-1">
                      Topic goal:
                    </span>
                    {pinnedGoal}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onClearGoal}
                  aria-label="Clear topic goal"
                  title="Clear topic goal"
                  className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800 transition-colors shrink-0 cursor-pointer"
                >
                  <X size={13} />
                </button>
              </div>
            </motion.div>
          )
        )}
      </AnimatePresence>
    </div>
  );
};
