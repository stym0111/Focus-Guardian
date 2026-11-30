import React from 'react';
import { Shield, Target, Clock, Compass, ArrowUpRight } from 'lucide-react';
import { motion } from 'motion/react';
import { StarterPrompt } from './types';

interface EmptyStateProps {
  onSelectPrompt: (prompt: StarterPrompt) => void;
}

const STARTER_PROMPTS: (StarterPrompt & { icon: React.ReactNode })[] = [
  {
    id: 'set-goal',
    title: 'Set a focus goal',
    subtitle: 'Tell Guardian what you are working on right now',
    prompt: "I'm working on a deep research report for the next 2 hours. Keep social feeds out of my way, but allow technical docs.",
    intent: 'goal',
    icon: <Target size={15} className="text-emerald-600 dark:text-emerald-400" />,
  },
  {
    id: 'urgent-pass',
    title: 'Request urgent access',
    subtitle: 'Open a time-boxed window for a real task',
    prompt: 'I need 10 minutes on YouTube to watch a specific debugging walkthrough for my current ticket.',
    intent: 'urgent',
    icon: <Clock size={15} className="text-slate-500 dark:text-zinc-400" />,
  },
  {
    id: 'review-drift',
    title: 'Check distraction drift',
    subtitle: 'Spot what pulls you off task and reset calmly',
    prompt: 'I keep switching tabs every few minutes this afternoon. Help me reset into a calm focus rhythm.',
    intent: 'site-context',
    icon: <Compass size={15} className="text-slate-500 dark:text-zinc-400" />,
  },
];

export const EmptyState: React.FC<EmptyStateProps> = ({ onSelectPrompt }) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="flex-1 flex flex-col justify-center px-4 py-6 max-w-full"
    >
      {/* Calm, centered emblem & intro */}
      <div className="flex flex-col items-center text-center mb-7">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-b from-emerald-500/12 to-emerald-500/[0.04] dark:from-emerald-400/15 dark:to-emerald-500/[0.04] border border-emerald-500/20 flex items-center justify-center mb-4">
          <Shield size={22} strokeWidth={1.9} className="text-emerald-600 dark:text-emerald-400" />
        </div>

        <h2
          className="text-[19px] font-semibold tracking-tight text-slate-900 dark:text-zinc-50 leading-snug max-w-[260px]"
          style={{ textWrap: 'balance' }}
        >
          How can I protect your focus?
        </h2>
        <p className="text-[12.5px] text-slate-500 dark:text-zinc-400 leading-relaxed mt-1.5 max-w-[285px]">
          Share your current goal, explain an urgent detour, or adjust your boundaries in plain language.
        </p>
      </div>

      {/* Soft, clean starter cards */}
      <div className="space-y-2">
        {STARTER_PROMPTS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectPrompt(item)}
            className="w-full text-left p-3.5 rounded-2xl bg-white dark:bg-zinc-900/90 border border-slate-200/80 dark:border-zinc-800/90 hover:border-emerald-500/35 dark:hover:border-emerald-500/35 hover:bg-white dark:hover:bg-zinc-900 transition-all duration-150 group flex items-start gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
          >
            <div className="w-8 h-8 rounded-xl bg-slate-100/90 dark:bg-zinc-800/90 flex items-center justify-center shrink-0 mt-0.5 group-hover:bg-emerald-50 dark:group-hover:bg-emerald-500/10 transition-colors">
              {item.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 transition-colors">
                  {item.title}
                </span>
                <ArrowUpRight
                  size={14}
                  className="text-slate-300 dark:text-zinc-600 group-hover:text-emerald-500 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                />
              </div>
              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 leading-snug mt-0.5">
                {item.subtitle}
              </p>
            </div>
          </button>
        ))}
      </div>
    </motion.div>
  );
};
