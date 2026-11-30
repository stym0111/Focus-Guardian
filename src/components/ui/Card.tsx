import React from 'react';
import { cn } from '../../lib/utils';
import { Share2 } from 'lucide-react';
import { useTranslation } from '../../contexts/I18nContext';

export const Card = ({ children, className, showShare, onShare, ...props }: { children: React.ReactNode; className?: string; showShare?: boolean; onShare?: (e: React.MouseEvent) => void; [key: string]: any }) => {
  const { t } = useTranslation();
  return (
  <div className={cn("bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 rounded-2xl p-4 shadow-sm border border-slate-200 dark:border-zinc-800 relative group", className)} {...props}>
    {showShare && (
      <button 
        onClick={onShare}
        className="absolute top-3 right-3 p-2 bg-white/90 dark:bg-zinc-800/90 backdrop-blur-sm text-zinc-400 hover:text-emerald-500 rounded-xl shadow-sm border border-slate-200 dark:border-zinc-700 opacity-0 group-hover:opacity-100 transition-all active:scale-95 z-20 share-btn-capture-hide cursor-pointer"
        title={t('shareStats') || "Share Stats"}
      >
        <Share2 size={16} />
      </button>
    )}
    {children}
  </div>
)};
