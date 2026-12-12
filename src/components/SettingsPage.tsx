import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  X,
  Shield,
  ShieldOff,
  Globe,
  Timer,
  Volume1,
  Volume2,
  Music,
  Mic,
  User as UserIcon,
  Database,
  Download,
  Trash2,
  ExternalLink,
  Plus,
  ChevronDown,
  ArrowLeft,
  Check,
  SlidersHorizontal,
  LogOut,
  LogIn,
  Clock,
  Lock,
  Bell,
  Eye,
  LayoutGrid,
  Sparkles,
  Sun,
  Moon,
  Monitor,
} from 'lucide-react';
import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import { cn } from '../lib/utils';
import { normalizeThemePreference, type ThemePreference } from '../lib/theme';
import { dbService } from '../services/db';
import { getAvailableVoices } from '../lib/speech';
import { signIn, signOut, updateSharingPreferences, FIREBASE_ENABLED } from '../firebase';
import { IS_EXTENSION, SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../constants';
import { Modal } from './Modal';
import { Button } from './ui';
import {
  aiService,
  checkOnDeviceAvailability,
  getSupportedCloudModels,
  normalizeCloudModel,
  normalizeInferencePreference,
  subscribeRemoteModelConfig,
  type CloudModelMetadata,
  type OnDeviceStatus,
} from '../ai';

type CategoryId =
  | 'all'
  | 'guardian-ai'
  | 'general'
  | 'protection'
  | 'deep-work'
  | 'audio'
  | 'account'
  | 'data';

interface CategoryMeta {
  id: CategoryId;
  label: string;
  description: string;
  icon: React.ReactNode;
}

interface SettingItemDef {
  id: string;
  category: Exclude<CategoryId, 'all'>;
  title: string;
  description: string;
  keywords: string[];
  render: () => React.ReactNode;
}

const formatHourLabel = (hour: number): string => {
  const normalized = ((hour % 24) + 24) % 24;
  const suffix = normalized >= 12 ? 'PM' : 'AM';
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12}:00 ${suffix}`;
};

const HOURS = Array.from({ length: 24 }, (_, i) => i);

const ToggleSwitch: React.FC<{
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

export const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { t, language, setLanguage, availableLanguages } = useTranslation();
  const {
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
    isSoundEnabled,
    selectedSound,
    soundVolume,
    customSounds = [],
    setCustomSounds,
    isVoiceEnabled,
    voiceURI,
    isBlockAllExceptEnabled,
    focusAllowedSites = [],
    user,
    isAuthReady,
    userProfile,
    setUserProfile,
    isAuthLoading,
    setIsAuthLoading,
    isSharingLoading,
    setIsSharingLoading,
    confirmModal,
    setConfirmModal,
    increaseUsageScore,
  } = useAppContext() as any;

  const [activeCategory, setActiveCategory] = useState<CategoryId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [isAdminInstalled, setIsAdminInstalled] = useState(false);
  const [isIncognitoAllowed, setIsIncognitoAllowed] = useState(false);
  const [allowedSitesDraft, setAllowedSitesDraft] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [onDeviceStatus, setOnDeviceStatus] = useState<OnDeviceStatus>('unavailable');
  const [nanoDownloadProgress, setNanoDownloadProgress] = useState<number | null>(null);
  const [isDownloadingNano, setIsDownloadingNano] = useState(false);
  const [supportedCloudModels, setSupportedCloudModels] = useState<CloudModelMetadata[]>(() =>
    getSupportedCloudModels()
  );
  const [aiHealth, setAiHealth] = useState<{
    status: 'ok' | 'fail_open' | 'fallback';
    source?: 'on_device' | 'in_cloud';
    reason?: string;
    errorCode?: string;
    updatedAt: number;
  } | null>(null);
  const [appVersion, setAppVersion] = useState<string>(() => {
    return (
      (typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.()?.version) ||
      localStorage.getItem('extensionVersion') ||
      '1.4.2'
    );
  });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashSaved = useCallback(() => {
    setStatusError(null);
    setSavedNotice(true);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => setSavedNotice(false), 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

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

  // Load voices for TTS dropdown
  useEffect(() => {
    const loadVoices = () => setVoices(getAvailableVoices());
    loadVoices();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      return () => {
        window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      };
    }
  }, []);

  // Detect uninstall protection (admin/force-installed) and extension version
  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.management?.getSelf) {
      chrome.management.getSelf((info) => {
        if (info && info.installType === 'admin') {
          setIsAdminInstalled(true);
        }
      });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['extensionVersion'], (res) => {
        if (res?.extensionVersion) {
          setAppVersion(String(res.extensionVersion));
        }
      });
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    checkOnDeviceAvailability().then((status) => {
      if (mounted) setOnDeviceStatus(status);
    });
    const unsubscribe = subscribeRemoteModelConfig((cfg) => {
      if (mounted) setSupportedCloudModels(cfg.supportedCloudModels);
    });
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.session) {
      chrome.storage.session
        .get([SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH])
        .then((res) => {
          if (!mounted) return;
          const val = res?.[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH];
          if (val && typeof val === 'object') setAiHealth(val as any);
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const handleDownloadGeminiNano = useCallback(() => {
    if (isDownloadingNano) return;
    setStatusError(null);
    setIsDownloadingNano(true);
    setOnDeviceStatus('downloading');
    setNanoDownloadProgress(0);

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local
        .set({ [STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE]: { startedAt: Date.now() } })
        .catch(() => {});
    }

    // Call synchronously in the click handler so Chrome's transient user activation stays valid.
    void aiService
      .warmUpLocalModel({
        skipAvailabilityCheck: true,
        onProgress: (p) => {
          setNanoDownloadProgress(Math.max(0, Math.min(100, Math.round(p * 100))));
        },
      })
      .then((nextStatus) => {
        setOnDeviceStatus(nextStatus);
        if (nextStatus === 'available') {
          setNanoDownloadProgress(100);
          flashSaved();
        } else if (nextStatus === 'unavailable') {
          setStatusError('On-device Gemini Nano is not supported on this device or Chrome build.');
        }
      })
      .catch((err) => {
        console.error('Failed to download Gemini Nano:', err);
        setStatusError('Could not complete Gemini Nano download. Please try again.');
        void checkOnDeviceAvailability().then(setOnDeviceStatus);
      })
      .finally(() => {
        setIsDownloadingNano(false);
      });
  }, [flashSaved, isDownloadingNano]);

  useEffect(() => {
    setAllowedSitesDraft(null);
  }, [focusAllowedSites?.join(',')]);

  const longBreakDuration = settings?.longBreakDuration ?? 15 * 60;
  const longBreakInterval = settings?.longBreakInterval ?? 4;
  const autoStartBreaks = settings?.autoStartBreaks ?? false;
  const autoStartFocus = settings?.autoStartFocus ?? false;
  const voiceVolume = settings?.voiceVolume ?? 0.8;
  const wakeHour = settings?.wakeHour ?? 8;
  const sleepHour = settings?.sleepHour ?? 22;

  const refreshIncognitoAccess = useCallback(() => {
    if (typeof chrome !== 'undefined' && chrome.extension?.isAllowedIncognitoAccess) {
      chrome.extension.isAllowedIncognitoAccess((allowed) => {
        setIsIncognitoAllowed(Boolean(allowed));
      });
    }
  }, []);

  useEffect(() => {
    refreshIncognitoAccess();
    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshIncognitoAccess();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [refreshIncognitoAccess]);

  const handleIncognitoToggle = (next: boolean) => {
    const extensionId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
    if (!extensionId || typeof chrome === 'undefined' || !chrome.tabs?.create) {
      setStatusError('Incognito permissions can only be configured inside the Chrome extension.');
      return;
    }

    const url = `chrome://extensions/?id=${extensionId}`;
    const guidance = next
      ? 'On the next page, find "Allow in Incognito" option and enable it.'
      : 'On the next page, find "Allow in Incognito" option and disable it.';

    alert(guidance);
    chrome.tabs.create({ url });
  };

  const openUninstallProtection = () => {
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('uninstall-protection.html')
        : '/uninstall-protection.html';

    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleUploadSound = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const isAudio =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|ogg|m4a|opus)$/i.test(file.name);

    if (!isAudio) {
      setStatusError('Please select a valid audio file (MP3, WAV, OGG, or M4A).');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setStatusError('Audio file is too large. Please upload a file under 15 MB.');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const audioBlob = new Blob([arrayBuffer], { type: file.type || 'audio/mpeg' });
      const newSound = {
        id: `custom-${Date.now()}`,
        name: file.name,
        data: audioBlob as any,
      };
      await dbService.saveSound(newSound);
      setCustomSounds((prev: any[]) => [...prev, newSound]);
      updateSettings({ selectedSound: newSound.id });
      flashSaved();
    } catch (err) {
      console.error('Failed to save custom sound:', err);
      setStatusError('Could not save custom sound. Browser storage quota may be full.');
    }
  };

  const handleDeleteCustomSound = async () => {
    if (!selectedSound?.startsWith('custom-')) return;
    await dbService.deleteSound(selectedSound);
    setCustomSounds((prev: any[]) => prev.filter((s: any) => s.id !== selectedSound));
    updateSettings({ selectedSound: 'rain' });
    flashSaved();
  };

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

  const settingItems: SettingItemDef[] = useMemo(
    () => [
      // --- GUARDIAN AI ---
      {
        id: 'stay-in-control',
        category: 'guardian-ai',
        title: 'Stay in Control',
        description:
          'Automatically chain focus sessions back-to-back. When enabled, relaxing or taking a distracting break requires asking Guardian AI, which checks your daily usage stats before granting a timed break.',
        keywords: [
          'stay in control',
          'guardian',
          'ai',
          'chain',
          'sessions',
          'break',
          'relax',
          'discipline',
          'accountability',
        ],
        render: () => (
          <ToggleSwitch
            checked={Boolean(settings?.stayInControl)}
            onChange={(next) => {
              updateSettings({ stayInControl: next });
              flashSaved();
            }}
            ariaLabel="Toggle Stay in Control"
          />
        ),
      },
      {
        id: 'ai-inference-mode',
        category: 'guardian-ai',
        title: 'AI Model Preference',
        description:
          onDeviceStatus === 'available'
            ? 'Choose whether AI runs on your device first (private, works offline) or in the cloud. On-device Gemini Nano is ready on this browser.'
            : onDeviceStatus === 'downloadable'
              ? 'Choose whether AI runs on your device or in the cloud. On-device Gemini Nano can be downloaded in Chrome.'
              : 'Choose whether AI runs on your device or in the cloud. On-device Gemini Nano is unavailable on this browser, so Cloud Gemini will be used when signed in.',
        keywords: [
          'ai',
          'gemini',
          'nano',
          'local',
          'on-device',
          'cloud',
          'hybrid',
          'firebase',
          'inference',
          'model',
          'prompt api',
        ],
        render: () => {
          const currentInferenceMode = normalizeInferencePreference(settings?.aiInferenceMode);
          return (
          <div className="flex flex-col items-end gap-1.5 min-w-[230px]">
            <div className="relative w-full">
              <select
                aria-label="AI Model Preference"
                value={currentInferenceMode}
                onChange={(e) => {
                  updateSettings({ aiInferenceMode: e.target.value as any });
                  flashSaved();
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
            <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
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
            {(onDeviceStatus === 'downloadable' || onDeviceStatus === 'downloading' || isDownloadingNano) && (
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
                onClick={async () => {
                  setIsAuthLoading(true);
                  try {
                    await signIn();
                    flashSaved();
                  } catch (err) {
                    console.error('Sign in failed:', err);
                    setStatusError('Sign-in was cancelled or could not complete.');
                  } finally {
                    setIsAuthLoading(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50"
              >
                <LogIn size={11} />
                <span>
                  {isAuthLoading
                    ? 'Connecting...'
                    : 'Sign in with Google to use Cloud Gemini'}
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
                  className="text-[11px] font-medium text-amber-600 dark:text-amber-400 text-right"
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
        },
      },
      {
        id: 'ai-cloud-model',
        category: 'guardian-ai',
        title: 'Cloud Gemini Model',
        description:
          'Select which cloud Gemini model Firebase AI Logic uses for cloud inference and fallback. Flash-Lite minimizes token latency and quota usage.',
        keywords: ['cloud', 'gemini', 'flash', 'lite', 'model', 'firebase', 'quota', 'speed'],
        render: () => (
          <div className="relative min-w-[230px]">
            <select
              aria-label="Cloud Gemini Model"
              value={normalizeCloudModel(settings?.aiCloudModel)}
              onChange={(e) => {
                updateSettings({ aiCloudModel: e.target.value as any });
                flashSaved();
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
        ),
      },

      // --- GENERAL & LANGUAGE ---
      {
        id: 'appearance-theme',
        category: 'general',
        title: 'Theme',
        description: 'Choose Dark (default), Light, or match your system appearance.',
        keywords: ['theme', 'dark', 'light', 'system', 'appearance', 'color', 'mode'],
        render: () => {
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
              className="inline-flex items-center rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-100/80 dark:bg-zinc-800/80 p-1 gap-1"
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
                      flashSaved();
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap',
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
        },
      },
      {
        id: 'app-language',
        category: 'general',
        title: t('appLanguage') || 'App Language',
        description:
          t('changeUiDisplayLanguage') ||
          'Choose the display language for the extension interface.',
        keywords: ['language', 'locale', 'translation', 'english', 'hindi', 'spanish', 'ui'],
        render: () => (
          <div className="relative min-w-[180px]">
            <select
              aria-label="App Language"
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value as any);
                flashSaved();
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
        ),
      },
      {
        id: 'active-hours',
        category: 'general',
        title: 'Active Day Window',
        description:
          'Define your typical wake and sleep hours used to frame hourly usage charts.',
        keywords: ['wake', 'sleep', 'hours', 'schedule', 'day', 'timeline', 'chart', 'morning', 'night'],
        render: () => (
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-zinc-400">
              <span>Wake</span>
              <div className="relative">
                <select
                  aria-label="Wake Hour"
                  value={wakeHour}
                  onChange={(e) => {
                    updateSettings({ wakeHour: Number(e.target.value) });
                    flashSaved();
                  }}
                  className="appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-8 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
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
            <span className="text-slate-300 dark:text-zinc-600" aria-hidden="true">
              –
            </span>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-zinc-400">
              <span>Sleep</span>
              <div className="relative">
                <select
                  aria-label="Sleep Hour"
                  value={sleepHour}
                  onChange={(e) => {
                    updateSettings({ sleepHour: Number(e.target.value) });
                    flashSaved();
                  }}
                  className="appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 pr-8 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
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
        ),
      },

      // --- PROTECTION & BLOCKING ---
      {
        id: 'strict-mode',
        category: 'protection',
        title: t('strictMode') || 'Strict Mode',
        description:
          strictModeCountdown !== null
            ? `Disabling Strict Mode in ${strictModeCountdown}s...`
            : t('cannotDisableLimits') ||
            'Locks active limits and blocks changes while a focus session or block rule is running.',
        keywords: ['strict', 'lock', 'discipline', 'hardcore', 'limits', 'bypass', 'countdown'],
        render: () => (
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
                flashSaved();
              }}
            />
          </div>
        ),
      },
      {
        id: 'safe-search',
        category: 'protection',
        title: t('safeSearch') || 'Safe Search',
        description:
          t('enforceSafeSearch') ||
          'Enforce SafeSearch filtering across supported search engines.',
        keywords: ['safe', 'search', 'filter', 'adult', 'explicit', 'google', 'bing'],
        render: () => (
          <ToggleSwitch
            checked={Boolean(settings?.safeSearch)}
            ariaLabel="Toggle Safe Search"
            onChange={(next) => {
              updateSettings({ safeSearch: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'limit-notifications',
        category: 'protection',
        title: t('notifications') || 'Limit Notifications',
        description:
          t('alertWhenLimitReached') ||
          'Show browser notifications when a website approaches or reaches its limit.',
        keywords: ['notifications', 'alerts', 'warnings', 'reminders', 'chrome'],
        render: () => (
          <ToggleSwitch
            checked={Boolean(settings?.notifications)}
            ariaLabel="Toggle Limit Notifications"
            onChange={(next) => {
              updateSettings({ notifications: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'grayscale-mode',
        category: 'protection',
        title: 'Grayscale Mode',
        description:
          'Automatically display commonly distracting websites in black and white to reduce visual temptation.',
        keywords: [
          'grayscale',
          'greyscale',
          'monochrome',
          'black and white',
          'color',
          'desaturate',
          'distracting',
          'temptation',
        ],
        render: () => (
          <ToggleSwitch
            checked={Boolean(settings?.grayscaleMode)}
            ariaLabel="Toggle Grayscale Mode"
            onChange={(next) => {
              updateSettings({ grayscaleMode: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'ask-everytime',
        category: 'protection',
        title: 'Ask Every Time',
        description:
          'Before entering a distracting site, ask how long you intend to stay for this session and automatically close the tab when time runs out.',
        keywords: [
          'ask',
          'every time',
          'everytime',
          'intention',
          'timer',
          'distracting',
          'close tab',
          'session',
        ],
        render: () => (
          <ToggleSwitch
            checked={settings?.askEveryTime !== false}
            ariaLabel="Toggle Ask Every Time"
            onChange={(next) => {
              updateSettings({ askEveryTime: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'allow-incognito',
        category: 'protection',
        title: 'Allow in Incognito Mode',
        description: isIncognitoAllowed
          ? 'Enabled in Chrome. Blocking, focus timers, and Guardian AI stay active in Incognito windows while website usage stats are not logged.'
          : 'Disabled in Chrome. Turn this on via Chrome extension settings so blocking, focus timers, and Guardian AI work in Incognito windows without logging usage stats.',
        keywords: [
          'incognito',
          'private',
          'privacy',
          'allow in incognito',
          'usage stats',
          'tracking',
          'extension',
        ],
        render: () => (
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              {isIncognitoAllowed ? 'Allowed' : 'Disabled'}
            </span>
            <ToggleSwitch
              checked={isIncognitoAllowed}
              ariaLabel="Toggle Allow in Incognito Mode"
              onChange={handleIncognitoToggle}
            />
          </div>
        ),
      },
      {
        id: 'uninstall-protection',
        category: 'protection',
        title: t('uninstallProtection') || 'Uninstall Protection',
        description: isAdminInstalled
          ? t('uninstallProtectionActive') ||
          'Uninstall protection is active via browser policy (force-installed).'
          : t('uninstallProtectionDesc') ||
          'Prevent impulsive removal of the extension using browser policy setup.',
        keywords: ['uninstall', 'remove', 'protection', 'policy', 'admin', 'lock', 'tamper'],
        render: () => (
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              {isAdminInstalled ? 'Active' : 'Not configured'}
            </span>
            <button
              type="button"
              onClick={openUninstallProtection}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{isAdminInstalled ? 'View Setup' : 'Configure'}</span>
              <ExternalLink size={13} />
            </button>
          </div>
        ),
      },

      // --- DEEP WORK & POMODORO ---
      {
        id: 'pomodoro-durations',
        category: 'deep-work',
        title: 'Timer Durations & Cycle',
        description:
          'Configure focus session length, short and long breaks, and how many sessions trigger a long break.',
        keywords: [
          'pomodoro',
          'timer',
          'work',
          'duration',
          'minutes',
          'short break',
          'long break',
          'interval',
          'sessions',
          'deep work',
        ],
        render: () => (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full pt-3">
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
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
                  flashSaved();
                }}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
              />
            </label>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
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
                  flashSaved();
                }}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
              />
            </label>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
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
                  flashSaved();
                }}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
              />
            </label>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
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
                  flashSaved();
                }}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
              />
            </label>
          </div>
        ),
      },
      {
        id: 'auto-start-breaks',
        category: 'deep-work',
        title: 'Auto-Start Break After Focus',
        description:
          'Automatically begin the break countdown when a focus session finishes.',
        keywords: ['auto', 'break', 'pomodoro', 'transition', 'focus'],
        render: () => (
          <ToggleSwitch
            checked={autoStartBreaks}
            ariaLabel="Toggle Auto-Start Break After Focus"
            onChange={(next) => {
              updateSettings({ autoStartBreaks: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'auto-start-focus',
        category: 'deep-work',
        title: 'Auto-Start Focus After Break',
        description:
          'Automatically start the next deep work session once your break ends.',
        keywords: ['auto', 'focus', 'pomodoro', 'next session', 'break'],
        render: () => (
          <ToggleSwitch
            checked={autoStartFocus}
            ariaLabel="Toggle Auto-Start Focus After Break"
            onChange={(next) => {
              updateSettings({ autoStartFocus: next });
              flashSaved();
            }}
          />
        ),
      },
      {
        id: 'focus-allowlist',
        category: 'deep-work',
        title: 'Block All Sites Except Allowlist',
        description:
          'During active focus sessions, block every website except the domains listed below.',
        keywords: [
          'block all',
          'allowlist',
          'whitelist',
          'exceptions',
          'domains',
          'deep work',
          'focus mode',
        ],
        render: () => (
          <div className="w-full space-y-3 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                Enable Allowlist-Only Focus Mode
              </span>
              <ToggleSwitch
                checked={Boolean(isBlockAllExceptEnabled)}
                ariaLabel="Toggle Block All Sites Except Allowlist"
                onChange={(next) => {
                  updateSettings({ isBlockAllExceptEnabled: next });
                  flashSaved();
                }}
              />
            </div>

            <div
              className={cn(
                'space-y-1.5 transition-opacity duration-200',
                !isBlockAllExceptEnabled && 'opacity-50 pointer-events-none select-none'
              )}
            >
              <div className="flex items-center justify-between">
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
                rows={4}
                value={
                  allowedSitesDraft !== null
                    ? allowedSitesDraft
                    : focusAllowedSites.join('\n')
                }
                onChange={(e) => setAllowedSitesDraft(e.target.value)}
                onBlur={() => {
                  const parsed = (allowedSitesDraft ?? focusAllowedSites.join('\n'))
                    .split('\n')
                    .map((s: string) => s.trim())
                    .filter(Boolean);
                  updateSettings({ focusAllowedSites: parsed });
                  setAllowedSitesDraft(null);
                  flashSaved();
                }}
                placeholder={
                  t('slackNotionPlaceholder') || 'slack.com\nnotion.so\ngithub.com'
                }
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 p-3 font-mono text-xs text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors resize-y"
              />
            </div>
          </div>
        ),
      },

      // --- AUDIO & VOICE ---
      {
        id: 'focus-soundscape',
        category: 'audio',
        title: 'Focus Soundscape',
        description:
          'Play looping ambient background audio during Deep Work sessions, or upload your own MP3.',
        keywords: [
          'soundscape',
          'ambient',
          'rain',
          'fire',
          'breeze',
          'music',
          'audio',
          'mp3',
          'upload',
          'white noise',
          'pixabay',
          'volume',
        ],
        render: () => (
          <div className="w-full space-y-4 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                Enable ambient audio during focus
              </span>
              <ToggleSwitch
                checked={Boolean(isSoundEnabled)}
                ariaLabel="Toggle Focus Soundscape"
                onChange={(next) => {
                  updateSettings({ isSoundEnabled: next });
                  if (next && increaseUsageScore) increaseUsageScore();
                  flashSaved();
                }}
              />
            </div>

            <div
              className={cn(
                'space-y-4 transition-opacity duration-200',
                !isSoundEnabled && 'opacity-50 pointer-events-none select-none'
              )}
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <select
                    aria-label="Ambient Sound Track"
                    value={selectedSound}
                    onChange={(e) => {
                      updateSettings({ selectedSound: e.target.value });
                      flashSaved();
                    }}
                    className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 pr-9 text-sm font-medium text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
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
                    size={15}
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                </div>

                <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-700 px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 transition-colors cursor-pointer whitespace-nowrap">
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
                    onClick={handleDeleteCustomSound}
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
                <div className="flex items-center gap-3">
                  <Volume1 size={16} className="text-slate-400 shrink-0" />
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    aria-label="Soundscape Volume"
                    value={soundVolume ?? 0.5}
                    onChange={(e) => {
                      updateSettings({ soundVolume: parseFloat(e.target.value) });
                      flashSaved();
                    }}
                    className="w-full h-1.5 accent-emerald-600 cursor-pointer"
                  />
                  <Volume2 size={16} className="text-slate-400 shrink-0" />
                </div>
              </div>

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
            </div>
          </div>
        ),
      },
      {
        id: 'voice-announcements',
        category: 'audio',
        title: 'Voice Announcements',
        description:
          'Speak timer start, break, and completion milestones using system text-to-speech.',
        keywords: ['voice', 'tts', 'speech', 'announcements', 'speak', 'volume', 'narrator'],
        render: () => (
          <div className="w-full space-y-4 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                Enable spoken timer announcements
              </span>
              <ToggleSwitch
                checked={Boolean(isVoiceEnabled)}
                ariaLabel="Toggle Voice Announcements"
                onChange={(next) => {
                  updateSettings({ isVoiceEnabled: next });
                  flashSaved();
                }}
              />
            </div>

            <div
              className={cn(
                'space-y-4 transition-opacity duration-200',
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
                      flashSaved();
                    }}
                    className="w-full appearance-none rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 pr-9 text-sm font-medium text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors cursor-pointer"
                  >
                    <option value="">
                      {t('defaultVoice') || 'Default System Voice'}
                    </option>
                    {voices.map((voice: any) => {
                      const id = voice.voiceURI || voice.voiceName;
                      const name = voice.name || voice.voiceName;
                      const lang = voice.lang ? ` (${voice.lang})` : '';
                      return (
                        <option key={id} value={id}>
                          {name}
                          {lang}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown
                    size={15}
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-600 dark:text-zinc-400">
                    Voice Volume
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-zinc-300">
                    {Math.round(voiceVolume * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <Volume1 size={16} className="text-slate-400 shrink-0" />
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    aria-label="Voice Volume"
                    value={voiceVolume}
                    onChange={(e) => {
                      updateSettings({ voiceVolume: parseFloat(e.target.value) });
                      flashSaved();
                    }}
                    className="w-full h-1.5 accent-emerald-600 cursor-pointer"
                  />
                  <Volume2 size={16} className="text-slate-400 shrink-0" />
                </div>
              </div>
            </div>
          </div>
        ),
      },

      // --- ACCOUNT & PRIVACY ---
      {
        id: 'google-account',
        category: 'account',
        title: 'Connected Account',
        description: !isAuthReady
          ? 'Checking Google account status...'
          : user
            ? `Signed in as ${user.displayName || user.email || 'Focus User'}${user.email ? ` · ${user.email}` : ''}`
            : 'Sign in with Google to sync your profile and connect with friends.',
        keywords: ['account', 'google', 'sign in', 'sign out', 'login', 'logout', 'profile', 'auth'],
        render: () =>
          !isAuthReady ? (
            <span className="text-xs font-medium text-slate-400 dark:text-zinc-500">
              Checking...
            </span>
          ) : user ? (
            <button
              type="button"
              onClick={async () => {
                setIsAuthLoading(true);
                try {
                  await signOut();
                  flashSaved();
                } catch (err) {
                  console.error('Sign out failed:', err);
                  setStatusError('Failed to sign out. Please try again.');
                } finally {
                  setIsAuthLoading(false);
                }
              }}
              disabled={isAuthLoading}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <LogOut size={14} />
              <span>{isAuthLoading ? 'Signing out...' : 'Sign out'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!FIREBASE_ENABLED || isAuthLoading}
              onClick={async () => {
                setIsAuthLoading(true);
                try {
                  await signIn();
                  flashSaved();
                } catch (err) {
                  console.error('Sign in failed:', err);
                  setStatusError('Sign-in was cancelled or could not complete.');
                } finally {
                  setIsAuthLoading(false);
                }
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <LogIn size={14} />
              <span>{isAuthLoading ? 'Connecting...' : 'Sign in with Google'}</span>
            </button>
          ),
      },
      {
        id: 'leaderboard-visibility',
        category: 'account',
        title: 'Public Friend Leaderboard',
        description: user
          ? 'Allow accepted friends to see your daily focus minutes on the leaderboard.'
          : 'Sign in first to manage friend leaderboard visibility.',
        keywords: ['privacy', 'private', 'public', 'friends', 'leaderboard', 'sharing', 'visibility'],
        render: () => (
          <ToggleSwitch
            checked={Boolean(userProfile?.sharingPreferences?.isPublic ?? true)}
            disabled={!user || isSharingLoading}
            ariaLabel="Toggle Public Friend Leaderboard"
            onChange={async (next) => {
              if (!user) return;
              setIsSharingLoading(true);
              try {
                const shareTopSite =
                  userProfile?.sharingPreferences?.shareTopSite ?? true;
                await updateSharingPreferences(shareTopSite, next);
                if (userProfile) {
                  setUserProfile({
                    ...userProfile,
                    sharingPreferences: {
                      ...userProfile.sharingPreferences,
                      isPublic: next,
                    },
                  });
                }
                flashSaved();
              } catch (err) {
                console.error('Failed to update sharing preference:', err);
                setStatusError('Could not update privacy preference.');
              } finally {
                setIsSharingLoading(false);
              }
            }}
          />
        ),
      },
      {
        id: 'share-top-site',
        category: 'account',
        title: 'Share Top Site With Friends',
        description: user
          ? 'Include your most-visited non-adult domain alongside your daily focus summary.'
          : 'Sign in first to configure top site sharing.',
        keywords: ['share', 'top site', 'domain', 'friends', 'privacy', 'leaderboard'],
        render: () => (
          <ToggleSwitch
            checked={Boolean(userProfile?.sharingPreferences?.shareTopSite ?? true)}
            disabled={!user || isSharingLoading}
            ariaLabel="Toggle Share Top Site"
            onChange={async (next) => {
              if (!user) return;
              setIsSharingLoading(true);
              try {
                const isPublic = userProfile?.sharingPreferences?.isPublic ?? true;
                await updateSharingPreferences(next, isPublic);
                if (userProfile) {
                  setUserProfile({
                    ...userProfile,
                    sharingPreferences: {
                      ...userProfile.sharingPreferences,
                      shareTopSite: next,
                    },
                  });
                }
                flashSaved();
              } catch (err) {
                console.error('Failed to update top site preference:', err);
                setStatusError('Could not update sharing preference.');
              } finally {
                setIsSharingLoading(false);
              }
            }}
          />
        ),
      },

      // --- DATA & BACKUP ---
      {
        id: 'export-data',
        category: 'data',
        title: t('exportData') || 'Export All Data',
        description:
          'Download a JSON backup containing your tracked websites and current preferences.',
        keywords: ['export', 'backup', 'download', 'json', 'data', 'save'],
        render: () => (
          <button
            type="button"
            onClick={async () => {
              await exportData();
              flashSaved();
            }}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download size={14} />
            <span>Export JSON</span>
          </button>
        ),
      },
      {
        id: 'reset-all-data',
        category: 'data',
        title: t('resetAllData') || 'Reset All Data',
        description:
          'Permanently erase local usage stats, blocking rules, custom sounds, and settings.',
        keywords: ['reset', 'delete', 'clear', 'wipe', 'factory', 'erase', 'danger'],
        render: () => (
          <button
            type="button"
            onClick={resetData}
            className="inline-flex items-center gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Trash2 size={14} />
            <span>Reset Data</span>
          </button>
        ),
      },
    ],
    [
      t,
      language,
      setLanguage,
      availableLanguages,
      wakeHour,
      sleepHour,
      settings,
      strictModeCountdown,
      toggleStrictMode,
      updateSettings,
      isAdminInstalled,
      focusSession,
      setFocusSession,
      countdownPhase,
      breakDuration,
      setBreakDuration,
      longBreakDuration,
      longBreakInterval,
      autoStartBreaks,
      autoStartFocus,
      isBlockAllExceptEnabled,
      focusAllowedSites,
      allowedSitesDraft,
      isSoundEnabled,
      selectedSound,
      soundVolume,
      customSounds,
      isVoiceEnabled,
      voiceURI,
      voices,
      voiceVolume,
      user,
      isAuthReady,
      userProfile,
      isAuthLoading,
      isSharingLoading,
      exportData,
      resetData,
      flashSaved,
      increaseUsageScore,
      onDeviceStatus,
      nanoDownloadProgress,
      isDownloadingNano,
      handleDownloadGeminiNano,
      supportedCloudModels,
      aiHealth,
    ]
  );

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

  const isStackedItem = (id: string) =>
    id === 'pomodoro-durations' ||
    id === 'focus-allowlist' ||
    id === 'focus-soundscape' ||
    id === 'voice-announcements';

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
              <span className="font-medium text-slate-500 dark:text-zinc-400">
                Settings
              </span>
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
                  : categories.find((c) => c.id === activeCategory)?.label ||
                  'All Settings'}
              </h1>
              <p className="text-sm text-slate-500 dark:text-zinc-400 mt-1">
                {normalizedQuery
                  ? `${matchingItems.length} ${matchingItems.length === 1 ? 'setting' : 'settings'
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
                        const stacked = isStackedItem(item.id);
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
                              {item.render()}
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
                  Nothing matched &ldquo;{searchQuery.trim()}&rdquo;. Try searching for
                  language, strict mode, pomodoro, sound, voice, or export.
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
        onClose={() =>
          setConfirmModal((prev: any) => ({ ...prev, isOpen: false }))
        }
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
              onClick={() =>
                setConfirmModal((prev: any) => ({ ...prev, isOpen: false }))
              }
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
