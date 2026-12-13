import React from 'react';
import {
  ChevronDown,
  Download,
  ExternalLink,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Sun,
  Trash2,
  Volume1,
  Volume2,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { normalizeThemePreference, type ThemePreference } from '../../lib/theme';
import { FIREBASE_ENABLED } from '../../firebase';
import { normalizeCloudModel, normalizeInferencePreference } from '../../ai';
import type { SettingsControllers } from './useSettingsControllers';

const HOURS = Array.from({ length: 24 }, (_, i) => i);

const formatHourLabel = (hour: number): string => {
  const normalized = ((hour % 24) + 24) % 24;
  const suffix = normalized >= 12 ? 'PM' : 'AM';
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12}:00 ${suffix}`;
};

export const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}> = ({ checked, onChange, disabled = false, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn(
      'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900',
      checked ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-zinc-700',
      disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
    )}
  >
    <span
      className={cn(
        'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-200',
        checked ? 'translate-x-6' : 'translate-x-1'
      )}
    />
  </button>
);

export const SettingControlRenderer: React.FC<{
  id: string;
  controllers: SettingsControllers;
  compact?: boolean;
}> = ({ id, controllers, compact = false }) => {
  const {
    t,
    language,
    setLanguage,
    availableLanguages,
    settings,
    updateSettings,
    strictModeCountdown,
    toggleStrictMode,
    exportData,
    resetData,
    focusSession,
    setFocusSession,
    countdownPhase,
    breakDuration,
    setBreakDuration,
    longBreakDuration,
    longBreakInterval,
    autoStartBreaks,
    autoStartFocus,
    voiceVolume,
    wakeHour,
    sleepHour,
    isSoundEnabled,
    selectedSound,
    soundVolume,
    customSounds,
    isVoiceEnabled,
    voiceURI,
    voices,
    isBlockAllExceptEnabled,
    focusAllowedSites,
    allowedSitesDraft,
    setAllowedSitesDraft,
    user,
    isAuthReady,
    userProfile,
    isAuthLoading,
    isSharingLoading,
    increaseUsageScore,
    isAdminInstalled,
    isIncognitoAllowed,
    onDeviceStatus,
    nanoDownloadProgress,
    isDownloadingNano,
    supportedCloudModels,
    aiHealth,
    flashSaved,
    handleDownloadGeminiNano,
    handleIncognitoToggle,
    openUninstallProtection,
    handleUploadSound,
    handleDeleteCustomSound,
    handleSignIn,
    handleSignOut,
    handleUpdateSharing,
  } = controllers;

  switch (id) {
    case 'stay-in-control':
      return (
        <ToggleSwitch
          checked={Boolean(settings?.stayInControl)}
          onChange={(next) => {
            updateSettings({ stayInControl: next });
            flashSaved(id);
          }}
          ariaLabel="Toggle Stay in Control"
        />
      );

    case 'ai-inference-mode': {
      const currentInferenceMode = normalizeInferencePreference(settings?.aiInferenceMode);
      return (
        <div
          className={cn(
            'flex flex-col gap-1.5',
            compact ? 'w-full items-stretch' : 'items-end min-w-[230px]'
          )}
        >
          <div className="relative w-full">
            <select
              aria-label="AI Model Preference"
              value={currentInferenceMode}
              onChange={(e) => {
                updateSettings({ aiInferenceMode: e.target.value as any });
                flashSaved(id);
              }}
              className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 pr-9 text-xs font-semibold text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
            >
              <option value="prefer_on_device">On-Device First (Cloud fallback)</option>
              <option value="prefer_in_cloud">Cloud First (On-Device fallback)</option>
              <option value="only_on_device">On-Device Only (Private, no cloud)</option>
            </select>
            <ChevronDown
              size={14}
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
          </div>
          <span
            className={cn(
              'text-[11px] font-medium text-slate-500 dark:text-zinc-400',
              compact ? 'text-left' : 'text-right'
            )}
          >
            On-device Gemini Nano:{' '}
            <strong
              className={cn(
                'font-semibold',
                onDeviceStatus === 'available'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-700 dark:text-zinc-300'
              )}
            >
              {onDeviceStatus === 'available'
                ? 'Ready'
                : onDeviceStatus === 'downloadable'
                ? 'Downloadable'
                : onDeviceStatus === 'downloading'
                ? nanoDownloadProgress !== null
                  ? `Downloading (${nanoDownloadProgress}%)`
                  : 'Downloading'
                : 'Unavailable'}
            </strong>
          </span>
          {(onDeviceStatus === 'downloadable' ||
            onDeviceStatus === 'downloading' ||
            isDownloadingNano) && (
            <div className="w-full flex flex-col gap-1.5">
              <button
                type="button"
                disabled={isDownloadingNano}
                onClick={handleDownloadGeminiNano}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-3 py-1.5 text-[11px] font-semibold text-white transition-colors cursor-pointer"
              >
                <Download size={12} />
                <span>
                  {isDownloadingNano || onDeviceStatus === 'downloading'
                    ? nanoDownloadProgress !== null
                      ? `Downloading Gemini Nano (${nanoDownloadProgress}%)...`
                      : 'Downloading Gemini Nano...'
                    : 'Download Gemini Nano'}
                </span>
              </button>
              {(isDownloadingNano || onDeviceStatus === 'downloading') && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-zinc-700">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                    style={{ width: `${Math.max(4, nanoDownloadProgress ?? 8)}%` }}
                  />
                </div>
              )}
            </div>
          )}
          {isAuthReady && !user && currentInferenceMode !== 'only_on_device' && (
            <button
              type="button"
              disabled={!FIREBASE_ENABLED || isAuthLoading}
              onClick={() => void handleSignIn(id)}
              className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50"
            >
              <LogIn size={11} />
              <span>
                {isAuthLoading ? 'Connecting...' : 'Sign in with Google to use Cloud Gemini'}
              </span>
            </button>
          )}
          {aiHealth &&
            (aiHealth.status === 'fail_open' || aiHealth.status === 'fallback') &&
            !(
              aiHealth.errorCode === 'AUTH_REQUIRED' &&
              (!isAuthReady || Boolean(user) || currentInferenceMode === 'only_on_device')
            ) &&
            Date.now() - aiHealth.updatedAt < 15 * 60_000 && (
              <span
                className={cn(
                  'text-[11px] font-medium text-amber-600 dark:text-amber-400',
                  compact ? 'text-left' : 'text-right'
                )}
                title={aiHealth.reason}
              >
                {aiHealth.status === 'fail_open'
                  ? aiHealth.errorCode === 'AUTH_REQUIRED'
                    ? 'Last tab check: failed open (sign in needed)'
                    : 'Last tab check: failed open (ALLOW fallback)'
                  : `Last tab check: fallback to ${
                      aiHealth.source === 'on_device' ? 'Nano' : 'Cloud'
                    }`}
              </span>
            )}
        </div>
      );
    }

    case 'ai-cloud-model':
      return (
        <div className={cn('relative', compact ? 'w-full min-w-0' : 'min-w-[230px]')}>
          <select
            aria-label="Cloud Gemini Model"
            value={normalizeCloudModel(settings?.aiCloudModel)}
            onChange={(e) => {
              updateSettings({ aiCloudModel: e.target.value as any });
              flashSaved(id);
            }}
            className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 pr-9 text-xs font-semibold text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
          >
            {supportedCloudModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={14}
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
          />
        </div>
      );

    case 'appearance-theme': {
      const currentTheme = normalizeThemePreference(settings?.theme);
      const themeOptions: Array<{
        id: ThemePreference;
        label: string;
        icon: React.ReactNode;
      }> = [
        { id: 'dark', label: 'Dark', icon: <Moon size={14} /> },
        { id: 'light', label: 'Light', icon: <Sun size={14} /> },
        { id: 'system', label: 'System', icon: <Monitor size={14} /> },
      ];
      return (
        <div
          role="radiogroup"
          aria-label="Theme"
          className={cn(
            'rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-100/80 dark:bg-zinc-800/80 p-1 gap-1',
            compact ? 'grid grid-cols-3 w-full' : 'inline-flex items-center'
          )}
        >
          {themeOptions.map((option) => {
            const selected = currentTheme === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  updateSettings({ theme: option.id });
                  flashSaved(id);
                }}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap',
                  selected
                    ? 'bg-white dark:bg-zinc-900 text-emerald-700 dark:text-emerald-400 shadow-xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                )}
              >
                {option.icon}
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      );
    }

    case 'app-language':
      return (
        <div className={cn('relative', compact ? 'w-full min-w-0' : 'min-w-[180px]')}>
          <select
            aria-label="App Language"
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value as any);
              flashSaved(id);
            }}
            className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 pr-9 text-sm font-medium text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
          >
            {availableLanguages.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={15}
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
          />
        </div>
      );

    case 'active-hours':
      return (
        <div
          className={cn(
            compact ? 'grid grid-cols-2 gap-2 w-full' : 'flex flex-wrap items-center gap-2.5'
          )}
        >
          <label
            className={cn(
              'flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-zinc-400 min-w-0',
              compact && 'flex-col items-stretch gap-1'
            )}
          >
            <span>Wake</span>
            <div className="relative w-full">
              <select
                aria-label="Wake Hour"
                value={wakeHour}
                onChange={(e) => {
                  updateSettings({ wakeHour: Number(e.target.value) });
                  flashSaved(id);
                }}
                className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-7 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHourLabel(h)}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={13}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
              />
            </div>
          </label>
          {!compact && (
            <span className="text-slate-300 dark:text-zinc-600" aria-hidden="true">
              –
            </span>
          )}
          <label
            className={cn(
              'flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-zinc-400 min-w-0',
              compact && 'flex-col items-stretch gap-1'
            )}
          >
            <span>Sleep</span>
            <div className="relative w-full">
              <select
                aria-label="Sleep Hour"
                value={sleepHour}
                onChange={(e) => {
                  updateSettings({ sleepHour: Number(e.target.value) });
                  flashSaved(id);
                }}
                className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-7 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHourLabel(h)}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={13}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
              />
            </div>
          </label>
        </div>
      );

    case 'strict-mode':
      return (
        <div className="flex items-center gap-3">
          {strictModeCountdown !== null && (
            <span className="text-xs font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {strictModeCountdown}s
            </span>
          )}
          <ToggleSwitch
            checked={Boolean(settings?.strictMode)}
            disabled={strictModeCountdown !== null}
            ariaLabel="Toggle Strict Mode"
            onChange={(next) => {
              toggleStrictMode(next);
              flashSaved(id);
            }}
          />
        </div>
      );

    case 'safe-search':
      return (
        <ToggleSwitch
          checked={Boolean(settings?.safeSearch)}
          ariaLabel="Toggle Safe Search"
          onChange={(next) => {
            updateSettings({ safeSearch: next });
            flashSaved(id);
          }}
        />
      );

    case 'limit-notifications':
      return (
        <ToggleSwitch
          checked={Boolean(settings?.notifications)}
          ariaLabel="Toggle Limit Notifications"
          onChange={(next) => {
            updateSettings({ notifications: next });
            flashSaved(id);
          }}
        />
      );

    case 'grayscale-mode':
      return (
        <ToggleSwitch
          checked={Boolean(settings?.grayscaleMode)}
          ariaLabel="Toggle Grayscale Mode"
          onChange={(next) => {
            updateSettings({ grayscaleMode: next });
            flashSaved(id);
          }}
        />
      );

    case 'ask-everytime':
      return (
        <ToggleSwitch
          checked={settings?.askEveryTime !== false}
          ariaLabel="Toggle Ask Every Time"
          onChange={(next) => {
            updateSettings({ askEveryTime: next });
            flashSaved(id);
          }}
        />
      );

    case 'allow-incognito':
      return (
        <div className="flex items-center gap-2.5">
          <span className="text-xs font-medium text-slate-500 dark:text-zinc-400 whitespace-nowrap">
            {isIncognitoAllowed ? 'Allowed' : 'Disabled'}
          </span>
          <ToggleSwitch
            checked={isIncognitoAllowed}
            ariaLabel="Toggle Allow in Incognito Mode"
            onChange={handleIncognitoToggle}
          />
        </div>
      );

    case 'uninstall-protection':
      return (
        <div className={cn('flex items-center gap-2.5 flex-wrap', compact && 'w-full justify-between')}>
          <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
            {isAdminInstalled ? 'Active' : 'Not configured'}
          </span>
          <button
            type="button"
            onClick={openUninstallProtection}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>{isAdminInstalled ? 'View Setup' : 'Configure'}</span>
            <ExternalLink size={13} />
          </button>
        </div>
      );

    case 'pomodoro-durations':
      return (
        <div
          className={cn(
            'grid gap-2.5 w-full',
            compact ? 'grid-cols-2 pt-1' : 'grid-cols-2 sm:grid-cols-4 gap-3 pt-3'
          )}
        >
          <label className="space-y-1 min-w-0">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 truncate">
              Work (min)
            </span>
            <input
              type="number"
              min={1}
              max={720}
              step={1}
              value={Math.floor((focusSession?.duration || 25 * 60) / 60)}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                if (!raw) return;
                const val = Math.max(1, Math.min(720, parseInt(raw, 10)));
                const duration = val * 60;
                setFocusSession((prev: any) => {
                  const inProgress =
                    prev.isActive ||
                    prev.remainingTime < prev.duration ||
                    countdownPhase === 'PAUSED';
                  return {
                    ...prev,
                    duration,
                    remainingTime: inProgress ? prev.remainingTime : duration,
                  };
                });
                flashSaved(id);
              }}
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-1.5 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </label>

          <label className="space-y-1 min-w-0">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 truncate">
              Short Break (min)
            </span>
            <input
              type="number"
              min={1}
              max={720}
              step={1}
              value={Math.floor((breakDuration || 5 * 60) / 60)}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                if (!raw) return;
                const val = Math.max(1, Math.min(720, parseInt(raw, 10)));
                setBreakDuration(val * 60);
                updateSettings({ shortBreakDuration: val * 60 });
                flashSaved(id);
              }}
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-1.5 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </label>

          <label className="space-y-1 min-w-0">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 truncate">
              Long Break (min)
            </span>
            <input
              type="number"
              min={1}
              max={720}
              step={1}
              value={Math.floor(longBreakDuration / 60)}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                if (!raw) return;
                const val = Math.max(1, Math.min(720, parseInt(raw, 10)));
                updateSettings({ longBreakDuration: val * 60 });
                flashSaved(id);
              }}
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-1.5 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </label>

          <label className="space-y-1 min-w-0">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400 truncate">
              Long Break Every
            </span>
            <input
              type="number"
              min={1}
              max={20}
              step={1}
              value={longBreakInterval}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                if (!raw) return;
                const val = Math.max(1, Math.min(20, parseInt(raw, 10)));
                updateSettings({ longBreakInterval: val });
                flashSaved(id);
              }}
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-1.5 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </label>
        </div>
      );

    case 'auto-start-breaks':
      return (
        <ToggleSwitch
          checked={autoStartBreaks}
          ariaLabel="Toggle Auto-Start Break After Focus"
          onChange={(next) => {
            updateSettings({ autoStartBreaks: next });
            flashSaved(id);
          }}
        />
      );

    case 'auto-start-focus':
      return (
        <ToggleSwitch
          checked={autoStartFocus}
          ariaLabel="Toggle Auto-Start Focus After Break"
          onChange={(next) => {
            updateSettings({ autoStartFocus: next });
            flashSaved(id);
          }}
        />
      );

    case 'focus-allowlist':
      return (
        <div className={cn('w-full space-y-3', compact ? 'pt-1' : 'pt-3')}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
              Enable Allowlist-Only Focus Mode
            </span>
            <ToggleSwitch
              checked={Boolean(isBlockAllExceptEnabled)}
              ariaLabel="Toggle Block All Sites Except Allowlist"
              onChange={(next) => {
                updateSettings({ isBlockAllExceptEnabled: next });
                flashSaved(id);
              }}
            />
          </div>

          <div
            className={cn(
              'space-y-1.5 transition-opacity duration-200',
              !isBlockAllExceptEnabled && 'opacity-50 pointer-events-none select-none'
            )}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                Allowed domains (one per line)
              </label>
              {isBlockAllExceptEnabled && focusAllowedSites.length === 0 && (
                <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {t('requiredForStrictMode') || 'Add at least one domain'}
                </span>
              )}
            </div>
            <textarea
              rows={compact ? 3 : 4}
              value={
                allowedSitesDraft !== null ? allowedSitesDraft : focusAllowedSites.join('\n')
              }
              onChange={(e) => setAllowedSitesDraft(e.target.value)}
              onBlur={() => {
                const parsed = (allowedSitesDraft ?? focusAllowedSites.join('\n'))
                  .split('\n')
                  .map((s: string) => s.trim())
                  .filter(Boolean);
                updateSettings({ focusAllowedSites: parsed });
                setAllowedSitesDraft(null);
                flashSaved(id);
              }}
              placeholder={t('slackNotionPlaceholder') || 'slack.com\nnotion.so\ngithub.com'}
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 p-2.5 font-mono text-xs text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors resize-y"
            />
          </div>
        </div>
      );

    case 'focus-soundscape':
      return (
        <div className={cn('w-full space-y-3', compact ? 'pt-1' : 'space-y-4 pt-3')}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
              Enable ambient audio during focus
            </span>
            <ToggleSwitch
              checked={Boolean(isSoundEnabled)}
              ariaLabel="Toggle Focus Soundscape"
              onChange={(next) => {
                updateSettings({ isSoundEnabled: next });
                if (next && increaseUsageScore) increaseUsageScore();
                flashSaved(id);
              }}
            />
          </div>

          <div
            className={cn(
              'space-y-3 transition-opacity duration-200',
              !isSoundEnabled && 'opacity-50 pointer-events-none select-none'
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className={cn('relative flex-1', compact ? 'min-w-[140px]' : 'min-w-[200px]')}>
                <select
                  aria-label="Ambient Sound Track"
                  value={selectedSound}
                  onChange={(e) => {
                    updateSettings({ selectedSound: e.target.value });
                    flashSaved(id);
                  }}
                  className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-8 text-xs font-medium text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
                >
                  <optgroup label="Built-in Sounds">
                    {(['rain', 'fire', 'breeze'] as const).map((sound) => (
                      <option key={sound} value={sound}>
                        {sound.charAt(0).toUpperCase() + sound.slice(1)} (.mp3)
                      </option>
                    ))}
                  </optgroup>
                  {customSounds.length > 0 && (
                    <optgroup label="Custom Sounds">
                      {customSounds.map((sound: any) => {
                        const hasExt = /\.[0-9a-z]+$/i.test(sound.name);
                        return (
                          <option key={sound.id} value={sound.id}>
                            {hasExt ? sound.name : `${sound.name}.mp3`}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                />
              </div>

              <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-700 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 transition-colors cursor-pointer whitespace-nowrap">
                <Plus size={14} />
                <span>{t('uploadMp3') || 'Upload Audio'}</span>
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={handleUploadSound}
                />
              </label>

              {selectedSound?.startsWith('custom-') && (
                <button
                  type="button"
                  onClick={() => void handleDeleteCustomSound()}
                  title="Delete custom sound"
                  className="inline-flex items-center justify-center rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-2 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors cursor-pointer"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600 dark:text-zinc-400">
                  {t('volume') || 'Soundscape Volume'}
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                  {Math.round((soundVolume ?? 0.5) * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Volume1 size={15} className="text-slate-400 shrink-0" />
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  aria-label="Soundscape Volume"
                  value={soundVolume ?? 0.5}
                  onChange={(e) => {
                    updateSettings({ soundVolume: parseFloat(e.target.value) });
                    flashSaved(id);
                  }}
                  className="w-full h-1.5 accent-emerald-600 cursor-pointer"
                />
                <Volume2 size={15} className="text-slate-400 shrink-0" />
              </div>
            </div>

            {!compact && (
              <div className="flex justify-end">
                <a
                  href="https://pixabay.com/sound-effects/search/white-noise/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  <span>Browse free white noise on Pixabay</span>
                  <ExternalLink size={12} />
                </a>
              </div>
            )}
          </div>
        </div>
      );

    case 'voice-announcements':
      return (
        <div className={cn('w-full space-y-3', compact ? 'pt-1' : 'space-y-4 pt-3')}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
              Enable spoken timer announcements
            </span>
            <ToggleSwitch
              checked={Boolean(isVoiceEnabled)}
              ariaLabel="Toggle Voice Announcements"
              onChange={(next) => {
                updateSettings({ isVoiceEnabled: next });
                flashSaved(id);
              }}
            />
          </div>

          <div
            className={cn(
              'space-y-3 transition-opacity duration-200',
              !isVoiceEnabled && 'opacity-50 pointer-events-none select-none'
            )}
          >
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Voice Selection
              </label>
              <div className="relative">
                <select
                  aria-label="Voice Selection"
                  value={voiceURI || ''}
                  onChange={(e) => {
                    updateSettings({ voiceURI: e.target.value });
                    flashSaved(id);
                  }}
                  className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-8 text-xs font-medium text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
                >
                  <option value="">{t('defaultVoice') || 'Default System Voice'}</option>
                  {voices.map((voice: any) => {
                    const vId = voice.voiceURI || voice.voiceName;
                    const name = voice.name || voice.voiceName;
                    const lang = voice.lang ? ` (${voice.lang})` : '';
                    return (
                      <option key={vId} value={vId}>
                        {name}
                        {lang}
                      </option>
                    );
                  })}
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600 dark:text-zinc-400">Voice Volume</span>
                <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                  {Math.round(voiceVolume * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Volume1 size={15} className="text-slate-400 shrink-0" />
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  aria-label="Voice Volume"
                  value={voiceVolume}
                  onChange={(e) => {
                    updateSettings({ voiceVolume: parseFloat(e.target.value) });
                    flashSaved(id);
                  }}
                  className="w-full h-1.5 accent-emerald-600 cursor-pointer"
                />
                <Volume2 size={15} className="text-slate-400 shrink-0" />
              </div>
            </div>
          </div>
        </div>
      );

    case 'google-account':
      if (!isAuthReady) {
        return (
          <span className="text-xs font-medium text-slate-400 dark:text-zinc-500">
            Checking...
          </span>
        );
      }
      return user ? (
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={isAuthLoading}
          className={cn(
            'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap',
            compact && 'w-full'
          )}
        >
          <LogOut size={14} />
          <span>{isAuthLoading ? 'Signing out...' : 'Sign out'}</span>
        </button>
      ) : (
        <button
          type="button"
          disabled={!FIREBASE_ENABLED || isAuthLoading}
          onClick={() => void handleSignIn(id)}
          className={cn(
            'inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap',
            compact && 'w-full'
          )}
        >
          <LogIn size={14} />
          <span>{isAuthLoading ? 'Connecting...' : 'Sign in with Google'}</span>
        </button>
      );

    case 'leaderboard-visibility':
      return (
        <ToggleSwitch
          checked={Boolean(userProfile?.sharingPreferences?.isPublic ?? true)}
          disabled={!user || isSharingLoading}
          ariaLabel="Toggle Public Friend Leaderboard"
          onChange={(next) => void handleUpdateSharing({ isPublic: next }, id)}
        />
      );

    case 'share-top-site':
      return (
        <ToggleSwitch
          checked={Boolean(userProfile?.sharingPreferences?.shareTopSite ?? true)}
          disabled={!user || isSharingLoading}
          ariaLabel="Toggle Share Top Site"
          onChange={(next) => void handleUpdateSharing({ shareTopSite: next }, id)}
        />
      );

    case 'export-data':
      return (
        <button
          type="button"
          onClick={async () => {
            await exportData();
            flashSaved(id);
          }}
          className={cn(
            'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap',
            compact && 'w-full'
          )}
        >
          <Download size={14} />
          <span>Export JSON</span>
        </button>
      );

    case 'reset-all-data':
      return (
        <button
          type="button"
          onClick={resetData}
          className={cn(
            'inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors cursor-pointer whitespace-nowrap',
            compact && 'w-full'
          )}
        >
          <Trash2 size={14} />
          <span>Reset Data</span>
        </button>
      );

    default:
      return null;
  }
};
