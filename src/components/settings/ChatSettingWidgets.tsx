import React from 'react';
import {
  Check,
  Database,
  Globe,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Timer,
  User as UserIcon,
  Volume2,
} from 'lucide-react';
import { getSettingEntry, type SettingCategoryId } from '../../settings/catalog';
import { SettingControlRenderer } from './SettingControls';
import { useSettingsControllers } from './useSettingsControllers';

const CATEGORY_ICONS: Record<SettingCategoryId, React.ReactNode> = {
  'guardian-ai': <Sparkles size={14} />,
  general: <Globe size={14} />,
  protection: <Shield size={14} />,
  'deep-work': <Timer size={14} />,
  audio: <Volume2 size={14} />,
  account: <UserIcon size={14} />,
  data: <Database size={14} />,
};

const FULL_WIDTH_IN_CHAT = new Set([
  'ai-inference-mode',
  'ai-cloud-model',
  'appearance-theme',
  'app-language',
  'active-hours',
  'uninstall-protection',
  'pomodoro-durations',
  'focus-allowlist',
  'focus-soundscape',
  'voice-announcements',
  'google-account',
  'export-data',
  'reset-all-data',
]);

export const ChatSettingWidgets: React.FC<{ settingIds: string[] }> = ({ settingIds }) => {
  const controllers = useSettingsControllers();

  const entries = settingIds
    .map((id) => getSettingEntry(id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  if (entries.length === 0) return null;

  return (
    <div className="mt-3 space-y-2.5 w-full min-w-0">
      {entries.map((entry) => {
        const isFullWidth = FULL_WIDTH_IN_CHAT.has(entry.id);
        const isSaved = controllers.savedSettingId === entry.id && controllers.savedNotice;
        const icon = CATEGORY_ICONS[entry.category] ?? <SlidersHorizontal size={14} />;

        const dynamicDescription =
          entry.id === 'google-account'
            ? !controllers.isAuthReady
              ? 'Checking Google account status...'
              : controllers.user
              ? `Signed in as ${controllers.user.displayName || controllers.user.email || 'Focus User'}`
              : entry.description
            : entry.id === 'strict-mode' && controllers.strictModeCountdown !== null
            ? `Disabling Strict Mode in ${controllers.strictModeCountdown}s...`
            : entry.description;

        return (
          <div
            key={entry.id}
            className="rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200/85 dark:border-zinc-800 p-3.5 transition-colors w-full min-w-0 overflow-hidden"
          >
            <div className={isFullWidth ? 'space-y-2.5' : 'flex items-start justify-between gap-3'}>
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <div className="w-7 h-7 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">
                  {icon}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100 leading-snug">
                      {entry.title}
                    </span>
                    {isSaved && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <Check size={11} />
                        Saved
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 leading-relaxed mt-0.5">
                    {dynamicDescription}
                  </p>
                </div>
              </div>

              {!isFullWidth && (
                <div className="shrink-0 pt-0.5">
                  <SettingControlRenderer id={entry.id} controllers={controllers} compact />
                </div>
              )}
            </div>

            {isFullWidth && (
              <div className="pt-2.5 mt-2.5 border-t border-slate-100 dark:border-zinc-800/80 w-full min-w-0">
                <SettingControlRenderer id={entry.id} controllers={controllers} compact />
              </div>
            )}

            {controllers.statusError && (
              <p className="mt-2 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                {controllers.statusError}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
};
