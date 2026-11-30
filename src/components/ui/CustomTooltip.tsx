import React from 'react';
import { cn } from '../../lib/utils';
import { SiteIcon } from './SiteIcon';
import { useTranslation } from '../../contexts/I18nContext';

// --- Components ---

export const CustomTooltip = ({ active, payload, label, type = 'time' }: any) => {
  const { t } = useTranslation();
  if (active && payload && payload.length) {
    const value = payload[0].value;
    const name = payload[0].name;
    const color = payload[0].payload.fill || payload[0].color || '#10b981';
    const icon = payload[0].payload.icon || payload[0].payload.domainIcon;

    return (
      <div className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 rounded-2xl shadow-xl animate-in fade-in zoom-in duration-200 min-w-[120px]">
        <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-1 truncate max-w-[150px]">{label || name}</div>
        <div className="flex items-center gap-2">
          {icon ? (
            <SiteIcon 
              domain={label || name || ''} 
              icon={icon} 
              size={16} 
              className="rounded-md overflow-hidden" 
            />
          ) : (
            <div className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
          )}
          <div className="text-sm font-black tracking-tight text-slate-800 dark:text-white">
            {type === 'time' ? (
              // If value is in minutes (like lineData/barData)
              (() => {
                if (typeof value !== 'number') return value;
                if (value < 1 && value > 0) return `${Math.round(value * 60)}s`;
                const h = Math.floor(value / 60);
                const m = Math.floor(value % 60);
                const s = Math.round((value % 1) * 60);
                if (h > 0) return `${h}h ${m}m`;
                if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
                return `${s}s`;
              })()
            ) : type === 'seconds' ? (
              // For Pie chart where value is in seconds
              (() => {
                const h = Math.floor(value / 3600);
                const m = Math.floor((value % 3600) / 60);
                const s = Math.floor(value % 60);
                if (h > 0) return `${h}h ${m}m`;
                if (m > 0) return `${m}m ${s}s`;
                return `${s}s`;
              })()
            ) : value}
          </div>
        </div>
        {payload[0].payload.percent !== undefined && (
          <div className="mt-1 text-[10px] font-bold text-emerald-500">
            {(payload[0].payload.percent * 100).toFixed(1)}{t('percentOfTotal') || '% of total'}
          </div>
        )}
      </div>
    );
  }
  return null;
};
