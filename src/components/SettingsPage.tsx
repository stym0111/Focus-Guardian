import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  X,
  Shield,
  Globe,
  Timer,
  Volume2,
  User as UserIcon,
  Database,
  ArrowLeft,
  Check,
  SlidersHorizontal,
  LayoutGrid,
  Sparkles,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { IS_EXTENSION } from '../constants';
import { Modal } from './Modal';
import { Button } from './ui';
import {
  SETTINGS_CATALOG,
  type SettingCategoryId,
} from '../settings/catalog';
import { useSettingsControllers } from './settings/useSettingsControllers';
import { SettingControlRenderer } from './settings/SettingControls';

type CategoryId = 'all' | SettingCategoryId;

interface CategoryMeta {
  id: CategoryId;
  label: string;
  description: string;
  icon: React.ReactNode;
}

export const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const controllers = useSettingsControllers();
  const {
    t,
    strictModeCountdown,
    user,
    isAuthReady,
    confirmModal,
    setConfirmModal,
    isAdminInstalled,
    isIncognitoAllowed,
    onDeviceStatus,
    savedNotice,
    statusError,
    setStatusError,
  } = controllers;

  const [activeCategory, setActiveCategory] = useState<CategoryId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [appVersion, setAppVersion] = useState<string>(() => {
    return (
      (typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.()?.version) ||
      localStorage.getItem('extensionVersion') ||
      '1.4.2'
    );
  });

  const searchInputRef = useRef<HTMLInputElement>(null);

  // Keyboard shortcut: "/" or Cmd/Ctrl+K focuses search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (!isTyping && e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        setSearchQuery('');
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['extensionVersion'], (res) => {
        if (res?.extensionVersion) {
          setAppVersion(String(res.extensionVersion));
        }
      });
    }
  }, []);

  const categories: CategoryMeta[] = useMemo(
    () => [
      {
        id: 'all',
        label: 'All Settings',
        description: 'Every preference across Focus Guardian in one place.',
        icon: <LayoutGrid size={16} />,
      },
      {
        id: 'guardian-ai',
        label: 'Guardian AI',
        description: 'Stay in Control chaining, on-device Gemini Nano, and cloud Gemini settings.',
        icon: <Sparkles size={16} />,
      },
      {
        id: 'general',
        label: 'General & Language',
        description: 'Theme appearance, interface language, and daily active tracking hours.',
        icon: <Globe size={16} />,
      },
      {
        id: 'protection',
        label: 'Protection & Blocking',
        description: 'Strict mode safeguards, SafeSearch, alerts, and uninstall lock.',
        icon: <Shield size={16} />,
      },
      {
        id: 'deep-work',
        label: 'Deep Work & Pomodoro',
        description: 'Session timers, break cadence, auto-start, and focus allowlist.',
        icon: <Timer size={16} />,
      },
      {
        id: 'audio',
        label: 'Audio & Voice',
        description: 'Ambient soundscapes, custom tracks, and spoken announcements.',
        icon: <Volume2 size={16} />,
      },
      {
        id: 'account',
        label: 'Account & Privacy',
        description: 'Google sign-in and friend leaderboard visibility preferences.',
        icon: <UserIcon size={16} />,
      },
      {
        id: 'data',
        label: 'Data & Backup',
        description: 'Export local records or reset all extension storage.',
        icon: <Database size={16} />,
      },
    ],
    []
  );

  const settingItems = useMemo(() => {
    return SETTINGS_CATALOG.map((entry) => {
      let title = entry.title;
      let description = entry.description;

      switch (entry.id) {
        case 'ai-inference-mode':
          description =
            onDeviceStatus === 'available'
              ? 'Choose whether AI runs on your device first (private, works offline) or in the cloud. On-device Gemini Nano is ready on this browser.'
              : onDeviceStatus === 'downloadable'
              ? 'Choose whether AI runs on your device or in the cloud. On-device Gemini Nano can be downloaded in Chrome.'
              : 'Choose whether AI runs on your device or in the cloud. On-device Gemini Nano is unavailable on this browser, so Cloud Gemini will be used when signed in.';
          break;
        case 'app-language':
          title = t('appLanguage') || entry.title;
          description = t('changeUiDisplayLanguage') || entry.description;
          break;
        case 'strict-mode':
          title = t('strictMode') || entry.title;
          description =
            strictModeCountdown !== null
              ? `Disabling Strict Mode in ${strictModeCountdown}s...`
              : t('cannotDisableLimits') || entry.description;
          break;
        case 'safe-search':
          title = t('safeSearch') || entry.title;
          description = t('enforceSafeSearch') || entry.description;
          break;
        case 'limit-notifications':
          title = t('notifications') || entry.title;
          description = t('alertWhenLimitReached') || entry.description;
          break;
        case 'allow-incognito':
          description = isIncognitoAllowed
            ? 'Enabled in Chrome. Blocking, focus timers, and Guardian AI stay active in Incognito windows while website usage stats are not logged.'
            : 'Disabled in Chrome. Turn this on via Chrome extension settings so blocking, focus timers, and Guardian AI work in Incognito windows without logging usage stats.';
          break;
        case 'uninstall-protection':
          title = t('uninstallProtection') || entry.title;
          description = isAdminInstalled
            ? t('uninstallProtectionActive') ||
              'Uninstall protection is active via browser policy (force-installed).'
            : t('uninstallProtectionDesc') || entry.description;
          break;
        case 'google-account':
          description = !isAuthReady
            ? 'Checking Google account status...'
            : user
            ? `Signed in as ${user.displayName || user.email || 'Focus User'}${
                user.email ? ` · ${user.email}` : ''
              }`
            : 'Sign in with Google to sync your profile and connect with friends.';
          break;
        case 'leaderboard-visibility':
          description = user
            ? 'Allow accepted friends to see your daily focus minutes on the leaderboard.'
            : 'Sign in first to manage friend leaderboard visibility.';
          break;
        case 'share-top-site':
          description = user
            ? 'Include your most-visited non-adult domain alongside your daily focus summary.'
            : 'Sign in first to configure top site sharing.';
          break;
        case 'export-data':
          title = t('exportData') || entry.title;
          break;
        case 'reset-all-data':
          title = t('resetAllData') || entry.title;
          break;
      }

      return {
        ...entry,
        title,
        description,
      };
    });
  }, [
    t,
    onDeviceStatus,
    strictModeCountdown,
    isIncognitoAllowed,
    isAdminInstalled,
    isAuthReady,
    user,
  ]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchingItems = useMemo(() => {
    if (!normalizedQuery) return settingItems;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return settingItems.filter((item) => {
      const haystack = `${item.title} ${item.description} ${item.keywords.join(' ')}`.toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [settingItems, normalizedQuery]);

  const countsByCategory = useMemo(() => {
    const counts: Record<CategoryId, number> = {
      all: matchingItems.length,
      'guardian-ai': 0,
      general: 0,
      protection: 0,
      'deep-work': 0,
      audio: 0,
      account: 0,
      data: 0,
    };
    matchingItems.forEach((item) => {
      counts[item.category] += 1;
    });
    return counts;
  }, [matchingItems]);

  const visibleSections = useMemo(() => {
    const sectionList = categories.filter((c) => c.id !== 'all') as Array<
      CategoryMeta & { id: Exclude<CategoryId, 'all'> }
    >;

    const targetSections =
      normalizedQuery || activeCategory === 'all'
        ? sectionList
        : sectionList.filter((s) => s.id === activeCategory);

    return targetSections
      .map((section) => ({
        ...section,
        items: matchingItems.filter((item) => item.category === section.id),
      }))
      .filter((section) => section.items.length > 0);
  }, [categories, activeCategory, normalizedQuery, matchingItems]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-zinc-100 font-sans selection:bg-emerald-100 selection:text-emerald-900">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200/80 dark:border-zinc-800/80 bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Brand & Breadcrumb */}
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Shield size={18} />
            </div>
            <div className="flex items-center gap-2 text-sm whitespace-nowrap">
              <span className="font-bold tracking-tight text-slate-900 dark:text-zinc-100">
                Focus Guardian
              </span>
              <span className="text-slate-300 dark:text-zinc-700" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-slate-500 dark:text-zinc-400">Settings</span>
            </div>
          </div>

          {/* Search Input */}
          <div className="flex-1 max-w-md">
            <div className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search settings (e.g. strict mode, timer, voice, export)..."
                aria-label="Search settings"
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 py-2 pl-10 pr-16 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 outline-none focus:border-emerald-500 focus:bg-white dark:focus:bg-zinc-900 transition-colors"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                >
                  <X size={14} />
                </button>
              ) : (
                <span className="pointer-events-none hidden sm:inline-block absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                  /
                </span>
              )}
            </div>
          </div>

          {/* Right Status / Return Action */}
          <div className="flex items-center gap-4 shrink-0">
            {savedNotice && (
              <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                <Check size={14} />
                <span>Saved</span>
              </span>
            )}
            {!IS_EXTENSION && (
              <button
                type="button"
                onClick={() => navigate('/')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="max-w-6xl mx-auto px-4 sm:px-8 py-8 flex flex-col lg:flex-row gap-8">
        {/* Left Sidebar Navigation */}
        <aside className="lg:w-60 shrink-0">
          <nav
            aria-label="Settings categories"
            className="lg:sticky lg:top-24 flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0"
          >
            {categories.map((cat) => {
              const isSelected = !normalizedQuery && activeCategory === cat.id;
              const matchCount = countsByCategory[cat.id];
              const isDimmed = Boolean(normalizedQuery) && matchCount === 0;

              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setActiveCategory(cat.id);
                    if (normalizedQuery) setSearchQuery('');
                  }}
                  className={cn(
                    'flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer text-left',
                    isSelected
                      ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-semibold'
                      : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-900 hover:text-slate-900 dark:hover:text-zinc-100',
                    isDimmed && 'opacity-40'
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={cn(
                        'shrink-0',
                        isSelected
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-400 dark:text-zinc-500'
                      )}
                    >
                      {cat.icon}
                    </span>
                    <span className="truncate">{cat.label}</span>
                  </span>
                  {normalizedQuery && (
                    <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                      {matchCount}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="hidden lg:block pt-6 mt-4 border-t border-slate-200/80 dark:border-zinc-800/80 px-3.5">
              <div className="text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
                Focus Guardian · v{appVersion}
              </div>
              <p className="text-xs text-slate-400 dark:text-zinc-500 mt-1">
                Changes sync automatically across tabs and the side panel.
              </p>
            </div>
          </nav>
        </aside>

        {/* Main Content Column */}
        <main className="flex-1 min-w-0 max-w-3xl space-y-8 pb-16">
          {/* Page Intro / Search Summary */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">
                {normalizedQuery
                  ? 'Search Results'
                  : categories.find((c) => c.id === activeCategory)?.label || 'All Settings'}
              </h1>
              <p className="text-sm text-slate-500 dark:text-zinc-400 mt-1">
                {normalizedQuery
                  ? `${matchingItems.length} ${
                      matchingItems.length === 1 ? 'setting' : 'settings'
                    } matching "${searchQuery.trim()}"`
                  : categories.find((c) => c.id === activeCategory)?.description}
              </p>
            </div>
            {normalizedQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline self-start sm:self-end cursor-pointer whitespace-nowrap"
              >
                Clear search
              </button>
            )}
          </div>

          {/* Inline Error Feedback */}
          {statusError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 flex items-center justify-between gap-4 text-xs font-medium text-rose-700 dark:text-rose-300">
              <span>{statusError}</span>
              <button
                type="button"
                onClick={() => setStatusError(null)}
                className="text-rose-500 hover:text-rose-700 cursor-pointer"
                aria-label="Dismiss message"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Sections */}
          {visibleSections.length > 0 ? (
            <div className="space-y-8">
              {visibleSections.map((section) => {
                const showSectionHeader = Boolean(normalizedQuery) || activeCategory === 'all';
                return (
                  <section key={section.id} className="space-y-3">
                    {showSectionHeader && (
                      <div className="flex items-baseline justify-between px-0.5">
                        <div>
                          <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                            {section.label}
                          </h2>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                            {section.description}
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="rounded-2xl border border-slate-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-slate-100 dark:divide-zinc-800/80 overflow-hidden">
                      {section.items.map((item) => {
                        const stacked = Boolean(item.stacked);
                        return (
                          <div
                            key={item.id}
                            className={cn(
                              'p-5 transition-colors',
                              stacked
                                ? 'flex flex-col gap-1'
                                : 'flex flex-col sm:flex-row sm:items-center justify-between gap-4'
                            )}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                                {item.title}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed max-w-xl">
                                {item.description}
                              </p>
                            </div>
                            <div className={cn(stacked ? 'w-full' : 'shrink-0')}>
                              <SettingControlRenderer id={item.id} controllers={controllers} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900 py-16 px-6 text-center space-y-3">
              <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-400 dark:text-zinc-500 flex items-center justify-center mx-auto">
                <SlidersHorizontal size={20} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  No matching settings
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-sm mx-auto">
                  Nothing matched &ldquo;{searchQuery.trim()}&rdquo;. Try searching for language,
                  strict mode, pomodoro, sound, voice, or export.
                </p>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveCategory('all');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  Clear search
                </button>
              </div>
            </div>
          )}

          {/* Mobile Footer */}
          <div className="lg:hidden text-center pt-4 text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
            Focus Guardian · v{appVersion}
          </div>
        </main>
      </div>

      {/* Confirmation Modal (for Reset All Data) */}
      <Modal
        isOpen={Boolean(confirmModal?.isOpen)}
        onClose={() => setConfirmModal((prev: any) => ({ ...prev, isOpen: false }))}
        title={confirmModal?.title || 'Confirm Action'}
      >
        <div className="space-y-6">
          <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
            {confirmModal?.message}
          </p>
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1 rounded-xl"
              onClick={() => setConfirmModal((prev: any) => ({ ...prev, isOpen: false }))}
            >
              {t('cancel') || 'Cancel'}
            </Button>
            <Button
              variant="primary"
              className="flex-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white border-none"
              onClick={() => {
                confirmModal?.onConfirm?.();
                setConfirmModal((prev: any) => ({ ...prev, isOpen: false }));
              }}
            >
              {t('confirm') || 'Confirm'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
