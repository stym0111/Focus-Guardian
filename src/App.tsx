import { HashRouter as Router, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { 
  BarChart3,
  Timer, 
  Trash2, 
  Shield, 
  ShieldOff,
  ChevronRight,
  Clock,
  ExternalLink,
  Zap,
  Hourglass,
  Activity,
  Copy,
  Check,
  Crown,
  UserPlus,
  Users,
  Heart,
  Star,
  MessageSquare,
  X,
  Settings as SettingsIcon
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, onSnapshot, getDoc, query, collection, where, addDoc, documentId } from 'firebase/firestore';

import { TrackedSite, Page, FocusSession, UsageHistory, UsageRule, FocusHistory, Settings, PomodoroTask } from './types';
import { 
  auth, 
  db, 
  signIn, 
  submitAnonymousDailyUsage,
  FIREBASE_ENABLED, 
  LeaderboardEntry, 
  syncUserProfile, 
  acceptFriendInvite, 
  uploadDailySync, 
  getUserProfile, 
  getUserByInviteCode,
  blockFriend, 
  unblockFriend,
  restrictFriend,
  unrestrictFriend,
  removeFriend, 
  generateInviteCode,
  revokeInviteCode,
  handleFirestoreError,
  OperationType
} from './firebase';
import { dbService } from './services/db';
import { isDomainMatch, normalizeDomain, normalizeRedirectUrl, cn, isScheduleActiveNow, DEFAULT_SHORT_VIDEO_PATTERNS } from './lib/utils';
import { applyThemeToDocument, cacheTheme, normalizeThemePreference } from './lib/theme';
import { hashPassword } from './lib/password';
import { generatePremiumSignature, verifyPremiumSignature, generateSyncChecksum } from './lib/premiumSecurity';
import { IS_EXTENSION, SESSION_STORAGE_KEYS, STORAGE_KEYS, ADULT_DOMAINS, FEATURE_FLAGS } from './constants';

import { cacheMissingIcons } from './services/iconService';
import {
  aiService,
  checkOnDeviceAvailability,
  hydrateRemoteModelConfigFromStorage,
  normalizeInferencePreference,
  subscribeToRemoteModelStorageChanges,
  syncAIRemoteConfig,
} from './ai';
import { prewarmFocusDecisionModel } from './ai/focusDecision';
import { guardianAIService } from './ai/guardian';

// --- Components ---
// --- Main App ---

const MOCK_GLOBAL_STATS = {
  totalSeconds: 12500 * 3600,
  activeUsersCount: 4250,
  topSites: [
    { domain: 'youtube.com', totalSeconds: 8500 * 3600 },
    { domain: 'instagram.com', totalSeconds: 4200 * 3600 },
    { domain: 'chromewebstore.google.com', totalSeconds: 3100 * 3600 },
    { domain: 'twitter.com', totalSeconds: 2800 * 3600 },
    { domain: 'facebook.com', totalSeconds: 1500 * 3600 },
    { domain: 'netflix.com', totalSeconds: 1200 * 3600 },
  ]
};

import { UsageStats } from './components/UsageStats';
import { TimelineSheet } from './components/TimelineSheet';

import { DeepWork } from './components/DeepWork';

import { Premium } from './components/Premium';

import { UsageLimits } from './components/UsageLimits';
import { GuardianAI } from './components/guardian';
import { SettingsPage } from './components/SettingsPage';

import { Modal } from './components/Modal';

import { RuleEditor } from './components/RuleEditor';
import { Card, Button, SiteIcon } from "./components/ui";
import { useUsageData } from './hooks/useUsageData';
import { useFocusTimer } from './hooks/useFocusTimer';

import { AppContext } from './contexts/AppContext';
import { useTranslation } from './contexts/I18nContext';

const EMPTY_ARRAY: any[] = [];

export default function App() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();

    const [statsTab, setStatsTab] = useState<'Personal' | 'Friends' | 'Global'>('Personal');
  const [timeFilter, setTimeFilter] = useState<'Today' | 'Week' | 'Month' | 'Custom'>('Today');
  const [currentDateOffset, setCurrentDateOffset] = useState(0);
  const [startDate, setStartDate] = useState<string | null>(() => {
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
  const [endDate, setEndDate] = useState<string | null>(() => {
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [limitsTab, setLimitsTab] = useState<'Sites' | 'General'>('Sites');
  const [showPremiumModal, setShowPremiumModal] = useState(false);

  const [sites, setSites] = useState<TrackedSite[]>([]);
  const [rules, setRules] = useState<UsageRule[]>([]);
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);
  const dashboardRef = useRef<HTMLDivElement>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [customSounds, setCustomSounds] = useState<{ id: string; name: string; data: Blob; isBuiltIn?: boolean }[]>([]);

  useEffect(() => {
    const flushQueueIfOnline = async () => {
      if (navigator.onLine) {
        await dbService.syncOfflineFriendActions({
          restrict: restrictFriend,
          unrestrict: unrestrictFriend,
          block: blockFriend,
          unblock: unblockFriend,
          remove: removeFriend
        });
      }
    };
    
    // Check on mount
    flushQueueIfOnline();

    const handleOnline = async () => {
      await flushQueueIfOnline();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  const updateSettings = (patches: Partial<Settings>) => {
    isInternalUpdate.current = false;
    lastLoadTime.current = Date.now();
    if (patches.aiInferenceMode !== undefined) {
      aiService.clearOnDeviceCooldowns();
    }
    setSettings(prev => {
      const base = prev || dbService.getDefaultSettings();
      const newSettings = { ...base, ...patches } as Settings;
      return newSettings;
    });
  };
  const [isFocusModeOn, setIsFocusModeOn] = useState(false);
  const [isFocusSetupModalOpen, setIsFocusSetupModalOpen] = useState(false);

  const increaseUsageScore = useCallback(() => {}, []);

  const [history, setHistory] = useState<UsageHistory[]>([]);
  const [focusHistory, setFocusHistory] = useState<FocusHistory[]>([]);
  const [pomodoroTasks, setPomodoroTasks] = useState<PomodoroTask[]>([]);
  
  const wakeHour = settings?.wakeHour ?? 8;
  const sleepHour = settings?.sleepHour ?? 22;
  const focusAllowedSites = useMemo(() => settings?.focusAllowedSites ?? EMPTY_ARRAY, [settings?.focusAllowedSites]);
  const selectedSound = settings?.selectedSound ?? 'rain';
  const isSoundEnabled = settings?.isSoundEnabled ?? false;
  const isVoiceEnabled = settings?.isVoiceEnabled ?? true;
  const voiceURI = settings?.voiceURI ?? '';
  const isBlockAllExceptEnabled = settings?.isBlockAllExceptEnabled ?? false;

  const {
    focusSession,
    setFocusSession,
    countdownPhase,
    setCountdownPhase,
    breakDuration,
    setBreakDuration,
    isBreak,
    setIsBreak,
    startSession,
    resetSession
  } = useFocusTimer({
    settings,
    isBlockAllExceptEnabled,
    selectedSound,
    isSoundEnabled,
    soundVolume: settings?.soundVolume ?? 0.5,
    customSounds,
    setIsFocusSetupModalOpen,
    increaseUsageScore
  });

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage && !isInternalUpdate.current) {
      chrome.storage.local.set({ [STORAGE_KEYS.IS_FOCUS_MODE_ON]: isFocusModeOn });
    }
  }, [isFocusModeOn]);

  const {
    totalTimeToday,
    activeDates,
    rangeSites,
    topSites,
    barData,
    trendData,
    wakingHourData
  } = useUsageData({
    sites,
    history,
    timeFilter,
    currentDateOffset,
    startDate,
    endDate,
    sleepHour,
    wakeHour
  });

  const [showBlockedOverlay, setShowBlockedOverlay] = useState<string | null>(null);
  const [isRudeMode, setIsRudeMode] = useState(false);
  const [frictionText, setFrictionText] = useState('');
  const FRICTION_SENTENCE = "I am choosing to be distracted for 5 minutes.";
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [blockedDomain, setBlockedDomain] = useState<string | null>(null);
  const selectedSite = useMemo(() => sites.find(s => s.id === selectedSiteId), [sites, selectedSiteId]);

  const [patternsText, setPatternsText] = useState('');
  const [patternsSaveSuccess, setPatternsSaveSuccess] = useState(false);

  useEffect(() => {
    if (selectedSite && selectedSite.domain === '__short-videos__') {
      const patterns = selectedSite.shortVideoPatterns || DEFAULT_SHORT_VIDEO_PATTERNS;
      setPatternsText(patterns.join('\n'));
      setPatternsSaveSuccess(false);
    }
  }, [selectedSiteId, selectedSite]);

  const selectedSiteIsCurrentlyBlocked = useMemo(() => {
    if (!selectedSite) return false;
    
    const now = new Date();
    const currentDay = now.getDay();
    const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
    
    // Check Rules
    const activeRules = rules.filter(r => r.isEnabled && r.websites.some(w => isDomainMatch(w, selectedSite.domain)));
    
    for (const rule of activeRules) {
      if (rule.methods.blockNow) return true;
      
      const isScheduled = rule.methods.schedules?.some(block => {
        return isScheduleActiveNow(block, currentDay, currentTime);
      });
      if (isScheduled) return true;
      
      if (rule.methods.dailyLimits) {
        const limit = rule.methods.dailyLimits[currentDay];
        if (limit !== null && limit !== undefined) {
          let timeSpent = 0;
          if (rule.sharedPool) {
            timeSpent = sites
              .filter(s => rule.websites.some(w => isDomainMatch(w, s.domain)))
              .reduce((acc, s) => acc + s.timeSpentToday, 0);
          } else {
            timeSpent = selectedSite.timeSpentToday;
          }
          if (timeSpent >= limit) return true;
        }
      }
    }

    // Legacy/Focus Mode check
    if (selectedSite.isPermanentlyBlocked) return true;
    if (isFocusModeOn && selectedSite.blockDuringFocusMode) return true;
    
    return false;
  }, [selectedSite, isFocusModeOn, rules, sites]);

  const selectedSiteIsLocked = settings?.strictMode && (isFocusModeOn || selectedSiteIsCurrentlyBlocked);

  const [friendsLeaderboard, setFriendsLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [shouldFlickerInvite, setShouldFlickerInvite] = useState(false);
  const [isAtLeastOneDayOld, setIsAtLeastOneDayOld] = useState<boolean>(false);
  const [incomingInviteData, setIncomingInviteData] = useState<any>(null);
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);

  const [user, setUser] = useState<User | null>(() => (FIREBASE_ENABLED ? auth.currentUser : null));
  const [isAuthReady, setIsAuthReady] = useState<boolean>(() => !FIREBASE_ENABLED);
  const [userProfile, setUserProfile] = useState<any>(null);
  const IS_EXTENSION_DEV = typeof process !== 'undefined' && process.env.EXTENSION_DEV === 'true';

  const [realIsPremium, setIsPremium] = useState(() => {
    const cachedIsPremium = localStorage.getItem('isPremium') === 'true';
    const expiresAt = Number(localStorage.getItem('premiumExpiresAt') || 0);
    const userId = localStorage.getItem('premiumUserId') || null;
    const checksum = localStorage.getItem('premiumChecksum') || '';
    
    if (cachedIsPremium && Date.now() < expiresAt && checksum) {
      const expectedChecksum = generateSyncChecksum(true, expiresAt, userId);
      if (expectedChecksum === checksum) {
        return true;
      }
    }
    return false;
  });

  const [devPremiumBypass, setDevPremiumBypass] = useState(() => {
    return localStorage.getItem('devPremiumBypass') === 'true';
  });

  const isPremium = useMemo(() => {
    if (!FEATURE_FLAGS.ENABLE_PREMIUM) {
      return true;
    }
    if (IS_EXTENSION_DEV) {
      return realIsPremium || devPremiumBypass;
    }
    return realIsPremium;
  }, [realIsPremium, devPremiumBypass, IS_EXTENSION_DEV]);

  // Sync devPremiumBypass to localStorage and chrome.storage.local
  useEffect(() => {
    if (IS_EXTENSION_DEV) {
      localStorage.setItem('devPremiumBypass', devPremiumBypass ? 'true' : 'false');
      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.set({ devPremiumBypass });
      }
    }
  }, [devPremiumBypass, IS_EXTENSION_DEV]);

  // Asynchronous callback to verify cache on storage events or mount
  const checkCachedPremiumWithSignature = useCallback(async (
    cachedIsPremium: boolean,
    expiresAt: number,
    userId: string | null,
    signature: string
  ) => {
    if (!cachedIsPremium) {
      setIsPremium(false);
      return false;
    }
    const isValid = await verifyPremiumSignature(cachedIsPremium, expiresAt, userId, signature);
    if (isValid) {
      setIsPremium(true);
      return true;
    } else {
      console.warn('[App] Invalid premium signature or expired cache detected. Clearing premium status.');
      setIsPremium(false);
      localStorage.setItem('isPremium', 'false');
      localStorage.removeItem('premiumExpiresAt');
      localStorage.removeItem('premiumUserId');
      localStorage.removeItem('premiumSignature');
      localStorage.removeItem('premiumChecksum');
      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.set({
          isPremium: false,
          premiumExpiresAt: 0,
          premiumUserId: '',
          premiumSignature: '',
          premiumChecksum: ''
        });
      }
      return false;
    }
  }, []);

  // Sync initial premium verification and handle changes in chrome storage
  useEffect(() => {
    if (!FEATURE_FLAGS.ENABLE_PREMIUM) return;
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.get([
        'isPremium',
        'premiumExpiresAt',
        'premiumUserId',
        'premiumSignature',
        'devPremiumBypass'
      ], (result: any) => {
        const isCurrentlyPremium = result.isPremium === true;
        const expiresAt = Number(result.premiumExpiresAt || 0);
        const userId = result.premiumUserId || null;
        const signature = result.premiumSignature || '';

        if (isCurrentlyPremium) {
          checkCachedPremiumWithSignature(true, expiresAt, userId, signature);
        } else {
          setIsPremium(false);
        }

        if (IS_EXTENSION_DEV && result.devPremiumBypass !== undefined) {
          const devBypassVal = result.devPremiumBypass === true;
          localStorage.setItem('devPremiumBypass', devBypassVal ? 'true' : 'false');
          setDevPremiumBypass(devBypassVal);
        }
      });

      const handleStorageChange = (changes: any, areaName: string) => {
        if (areaName === 'local') {
          if (changes.isPremium !== undefined) {
            chrome.storage.local.get([
              'isPremium',
              'premiumExpiresAt',
              'premiumUserId',
              'premiumSignature'
            ], (res: any) => {
              const isPremVal = res.isPremium === true;
              const expVal = Number(res.premiumExpiresAt || 0);
              const uidVal = res.premiumUserId || null;
              const sigVal = res.premiumSignature || '';
              if (isPremVal) {
                checkCachedPremiumWithSignature(true, expVal, uidVal, sigVal);
              } else {
                setIsPremium(false);
              }
            });
          }
          if (IS_EXTENSION_DEV && changes.devPremiumBypass !== undefined) {
            const devBypassVal = changes.devPremiumBypass.newValue === true;
            localStorage.setItem('devPremiumBypass', devBypassVal ? 'true' : 'false');
            setDevPremiumBypass(devBypassVal);
          }
        }
      };

      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      };
    } else {
      // Local storage fallback for simple browser mode
      const cachedIsPremium = localStorage.getItem('isPremium') === 'true';
      const expiresAt = Number(localStorage.getItem('premiumExpiresAt') || 0);
      const userId = localStorage.getItem('premiumUserId') || null;
      const signature = localStorage.getItem('premiumSignature') || '';
      if (cachedIsPremium) {
        checkCachedPremiumWithSignature(true, expiresAt, userId, signature);
      }
    }
  }, [IS_EXTENSION_DEV, checkCachedPremiumWithSignature]);

  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [isSharingLoading, setIsSharingLoading] = useState(false);
  const [globalStats, setGlobalStats] = useState<any>(null);
  const effectiveGlobalStats = useMemo(() => {
    if (globalStats) return globalStats;
    if (!IS_EXTENSION) return MOCK_GLOBAL_STATS;
    return null;
  }, [globalStats]);

  const [copySuccess, setCopySuccess] = useState(false);

  const [isAddSiteOpen, setIsAddSiteOpen] = useState(false);
  const [newSiteDomain, setNewSiteDomain] = useState('');
  const isInternalUpdate = useRef(false);
  const lastLoadTime = useRef(0);
  
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  const [strictModeCountdown, setStrictModeCountdown] = useState<number | null>(null);

  const lastHandledAppealTsRef = useRef<number>(0);
  const canAutoDownloadNanoRef = useRef<boolean>(false);
  const [nanoBannerProgress, setNanoBannerProgress] = useState<number | null>(null);
  const [showNanoBanner, setShowNanoBanner] = useState(false);

  // Hydrate & sync Remote Config AI models on UI mount (persisted to chrome.storage.local for SW)
  useEffect(() => {
    subscribeToRemoteModelStorageChanges();
    void hydrateRemoteModelConfigFromStorage();
    void syncAIRemoteConfig();
  }, []);

  // Pre-check Gemini Nano availability & trigger download synchronously on the first click
  // anywhere in the extension Side Panel when on-device inference is enabled.
  useEffect(() => {
    if (location.pathname === '/settings') {
      canAutoDownloadNanoRef.current = false;
      return;
    }

    const mode = normalizeInferencePreference(settings?.aiInferenceMode);
    const wantsOnDevice = mode === 'prefer_on_device' || mode === 'only_on_device';
    if (!wantsOnDevice) {
      canAutoDownloadNanoRef.current = false;
      return;
    }

    let cancelled = false;
    const prepareAutoDownload = async () => {
      try {
        let alreadyHandled = false;
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const res = await chrome.storage.local
            .get([STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE])
            .catch(() => null);
          const dlState = res?.[STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE] as
            | { dismissed?: boolean; startedAt?: number }
            | undefined;
          if (dlState?.dismissed || dlState?.startedAt) {
            alreadyHandled = true;
          }
        }
        if (cancelled) {
          canAutoDownloadNanoRef.current = false;
          return;
        }
        const status = await checkOnDeviceAvailability();
        if (!cancelled) {
          canAutoDownloadNanoRef.current = status === 'downloadable' && !alreadyHandled;
          if (status === 'available') {
            if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
              chrome.runtime.sendMessage({ type: 'PREWARM_GUARDIAN_AI' }, () => {
                void chrome.runtime?.lastError;
              });
            } else {
              void guardianAIService
                .prewarmGeneralSession(mode)
                .then(() => prewarmFocusDecisionModel(mode, { includeGoalValidation: false }));
            }
          }
        }
      } catch {
        if (!cancelled) canAutoDownloadNanoRef.current = false;
      }
    };

    void prepareAutoDownload();

    const handleFirstClick = () => {
      if (!canAutoDownloadNanoRef.current) return;
      canAutoDownloadNanoRef.current = false;
      window.removeEventListener('click', handleFirstClick, true);

      setShowNanoBanner(true);
      setNanoBannerProgress(0);
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        void chrome.storage.local
          .set({ [STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE]: { startedAt: Date.now() } })
          .catch(() => {});
      }

      // Synchronous call keeps Chrome's user-activation token intact for LanguageModel.create().
      void aiService
        .warmUpLocalModel({
          skipAvailabilityCheck: true,
          onProgress: (p) => {
            setNanoBannerProgress(Math.max(0, Math.min(100, Math.round(p * 100))));
          },
        })
        .then((status) => {
          if (status === 'available') {
            setNanoBannerProgress(100);
            window.setTimeout(() => setShowNanoBanner(false), 1800);
            if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
              chrome.runtime.sendMessage({ type: 'PREWARM_GUARDIAN_AI' }, () => {
                void chrome.runtime?.lastError;
              });
            } else {
              void guardianAIService
                .prewarmGeneralSession(mode)
                .then(() => prewarmFocusDecisionModel(mode, { includeGoalValidation: false }));
            }
          } else if (status === 'unavailable') {
            setShowNanoBanner(false);
          }
        })
        .catch(() => {
          setShowNanoBanner(false);
        });
    };

    window.addEventListener('click', handleFirstClick, { capture: true });
    return () => {
      cancelled = true;
      window.removeEventListener('click', handleFirstClick, true);
    };
  }, [location.pathname, settings?.aiInferenceMode]);

  const dismissNanoBanner = useCallback(() => {
    setShowNanoBanner(false);
    canAutoDownloadNanoRef.current = false;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local
        .set({
          [STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE]: {
            startedAt: Date.now(),
            dismissed: true,
          },
        })
        .catch(() => {});
    }
  }, []);

  // Guardian AI Appeal handoff: switch sidepanel to Guardian AI tab when user clicks Appeal
  useEffect(() => {
    const navigateToGuardianForAppeal = (appeal: any) => {
      if (!appeal) return;
      const ts = Number(appeal.requestedAt) || Date.now();
      if (ts <= lastHandledAppealTsRef.current) return;
      lastHandledAppealTsRef.current = ts;
      navigate('/guardian');
    };

    if (IS_EXTENSION && typeof chrome !== 'undefined') {
      if (chrome.storage?.local) {
        chrome.storage.local.get([STORAGE_KEYS.GUARDIAN_PENDING_APPEAL], (res) => {
          const pending = res?.[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL] as any;
          if (pending && typeof pending.requestedAt === 'number' && Date.now() - pending.requestedAt < 120_000) {
            navigateToGuardianForAppeal(pending);
          }
        });
      }

      const handleAppealStorage = (changes: any, areaName?: string) => {
        if (areaName && areaName !== 'local') return;
        const nextAppeal = changes?.[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]?.newValue;
        if (nextAppeal) {
          navigateToGuardianForAppeal(nextAppeal);
        }
      };

      const handleRuntimeMessage = (message: any) => {
        if (message?.type === 'NAVIGATE_GUARDIAN_APPEAL' && message.appeal) {
          navigateToGuardianForAppeal(message.appeal);
        }
      };

      chrome.storage?.onChanged?.addListener(handleAppealStorage);
      chrome.runtime?.onMessage?.addListener(handleRuntimeMessage);

      return () => {
        chrome.storage?.onChanged?.removeListener(handleAppealStorage);
        chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
      };
    }
  }, [navigate]);

  // Side Panel Heartbeat: Increase update frequency when UI is open & handle Rating Flow
  useEffect(() => {
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
      // Send initial pings
      chrome.runtime.sendMessage({ type: 'SIDE_PANEL_OPENED' });
      chrome.runtime.sendMessage({ type: 'SIDE_PANEL_PING' });
      
      const interval = setInterval(() => {
        chrome.runtime.sendMessage({ type: 'SIDE_PANEL_PING' });
      }, 5000); // Update every 5 seconds when panel is open
      
      return () => clearInterval(interval);
    }
  }, []);

  useEffect(() => {
    const runRatingCheck = async () => {
      let openCount = parseInt(localStorage.getItem('sidepanelOpenCount') || '0', 10);

      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
        try {
          const res = await new Promise<any>((resolve) => {
            chrome.storage.local.get(['sidepanelOpenCount'], resolve);
          });
          if (res && res.sidepanelOpenCount !== undefined) {
            openCount = res.sidepanelOpenCount;
          }
        } catch (e) {
          console.error("Error reading chrome.storage for rating", e);
        }
      }

      // Increment count
      const newCount = openCount + 1;
      localStorage.setItem('sidepanelOpenCount', newCount.toString());
      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.set({ sidepanelOpenCount: newCount });
      }
    };

    runRatingCheck();
  }, []);

  // Load cached friends and check user installation age
  useEffect(() => {
    // Load cached friends from IndexedDB on start
    dbService.getFriends().then(cached => {
      if (cached && cached.length > 0) {
        setFriendsLeaderboard(cached as LeaderboardEntry[]);
      }
    }).catch(console.error);
  }, []);

  useEffect(() => {
    let installTime = localStorage.getItem('focus_shield_first_install_time');
    if (!installTime) {
      const todayStr = new Date().toISOString().split('T')[0];
      const hasPastHistory = history && history.some(h => h.date !== todayStr);
      if (hasPastHistory) {
        const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
        localStorage.setItem('focus_shield_first_install_time', twoDaysAgo.toString());
        installTime = twoDaysAgo.toString();
      } else {
        const nowStr = Date.now().toString();
        localStorage.setItem('focus_shield_first_install_time', nowStr);
        installTime = nowStr;
      }
    }
    const ageInMs = Date.now() - Number(installTime);
    setIsAtLeastOneDayOld(ageInMs >= 24 * 60 * 60 * 1000);
  }, [history]);



   // Handle Auth & Profiling
  useEffect(() => {
    if (!FIREBASE_ENABLED) {
      setIsAuthReady(true);
      return;
    }
    
    let subUnsubscribe: (() => void) | null = null;

    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      // Clean up previous subscription when state or user changes
      if (subUnsubscribe) {
        subUnsubscribe();
        subUnsubscribe = null;
      }

      setUser(u);
      setIsAuthReady(true);
      if (u) {
        if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.session) {
          chrome.storage.session
            .get([SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH])
            .then((res) => {
              const health = res?.[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH] as any;
              if (health?.errorCode === 'AUTH_REQUIRED') {
                void chrome.storage.session.remove([SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]);
              }
            })
            .catch(() => {});
        }
        try {
          await syncUserProfile(u);
          const profile = await getUserProfile(u.uid);
          setUserProfile(profile);
        } catch (err) {
          console.warn('[App] Failed to sync/load user profile:', err);
        }

        // check if last verified was valid and signed
        if (!FEATURE_FLAGS.ENABLE_PREMIUM) {
          return;
        }
        if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
          chrome.storage.local.get([
            'isPremium',
            'premiumExpiresAt',
            'premiumUserId',
            'premiumSignature'
          ], async (result: any) => {
            const isCurrentlyPremium = result.isPremium === true;
            const expiresAt = Number(result.premiumExpiresAt || 0);
            const userId = result.premiumUserId || null;
            const signature = result.premiumSignature || '';

            const isCacheValid = isCurrentlyPremium && 
              userId === u.uid && 
              await verifyPremiumSignature(true, expiresAt, userId, signature);

            if (isCacheValid) {
              console.log('[App] Premium verified from cache with valid cryptographic signature. Skipping live subscription query.');
              setIsPremium(true);
              return;
            }

            // Listen for Subscription (Dodo Payments agnostic)
            const docRef = doc(db, 'customers', u.uid, 'subscriptions', 'primary');
            subUnsubscribe = onSnapshot(docRef, async (docSnap) => {
              const premiumStatus = docSnap.exists() && ['trialing', 'active'].includes(docSnap.data()?.status);
              if (premiumStatus) {
                // Generate secure cache signatures valid for 7 days
                const duration = 7 * 24 * 60 * 60 * 1000;
                const newExpiresAt = Date.now() + duration;
                const newSignature = await generatePremiumSignature(true, newExpiresAt, u.uid);
                const newChecksum = generateSyncChecksum(true, newExpiresAt, u.uid);

                localStorage.setItem('isPremium', 'true');
                localStorage.setItem('premiumExpiresAt', newExpiresAt.toString());
                localStorage.setItem('premiumUserId', u.uid);
                localStorage.setItem('premiumSignature', newSignature);
                localStorage.setItem('premiumChecksum', newChecksum);

                if (chrome.storage) {
                  chrome.storage.local.set({ 
                    isPremium: true,
                    premiumExpiresAt: newExpiresAt,
                    premiumUserId: u.uid,
                    premiumSignature: newSignature,
                    premiumChecksum: newChecksum
                  });
                }
                setIsPremium(true);
              } else {
                localStorage.setItem('isPremium', 'false');
                localStorage.removeItem('premiumExpiresAt');
                localStorage.removeItem('premiumUserId');
                localStorage.removeItem('premiumSignature');
                localStorage.removeItem('premiumChecksum');

                if (chrome.storage) {
                  chrome.storage.local.set({
                    isPremium: false,
                    premiumExpiresAt: 0,
                    premiumUserId: '',
                    premiumSignature: '',
                    premiumChecksum: ''
                  });
                }
                setIsPremium(false);
              }
            }, (err) => {
              console.error('[App] Failed to listen to subscriptions:', err);
              if (isCurrentlyPremium) {
                console.log('[App] Error in live listener, keeping cached premium status.');
                setIsPremium(true);
              }
            });
          });
        } else {
          // Non-extension or storage-less runtime backup
          const docRef = doc(db, 'customers', u.uid, 'subscriptions', 'primary');
          subUnsubscribe = onSnapshot(docRef, async (docSnap) => {
            const premiumStatus = docSnap.exists() && ['trialing', 'active'].includes(docSnap.data()?.status);
            if (premiumStatus) {
              const duration = 7 * 24 * 60 * 60 * 1000;
              const newExpiresAt = Date.now() + duration;
              const newSignature = await generatePremiumSignature(true, newExpiresAt, u.uid);
              const newChecksum = generateSyncChecksum(true, newExpiresAt, u.uid);

              localStorage.setItem('isPremium', 'true');
              localStorage.setItem('premiumExpiresAt', newExpiresAt.toString());
              localStorage.setItem('premiumUserId', u.uid);
              localStorage.setItem('premiumSignature', newSignature);
              localStorage.setItem('premiumChecksum', newChecksum);
              setIsPremium(true);
            } else {
              localStorage.setItem('isPremium', 'false');
              localStorage.removeItem('premiumExpiresAt');
              localStorage.removeItem('premiumUserId');
              localStorage.removeItem('premiumSignature');
              localStorage.removeItem('premiumChecksum');
              setIsPremium(false);
            }
          }, (err) => {
            console.error('[App] Failed to listen to subscriptions:', err);
          });
        }
      } else {
        setUserProfile(null);
        if (!FEATURE_FLAGS.ENABLE_PREMIUM) {
          return;
        }
        // Only set non-premium if we don't have a valid active local premium cache
        if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
          chrome.storage.local.get([
            'isPremium',
            'premiumExpiresAt',
            'premiumUserId',
            'premiumSignature'
          ], async (result: any) => {
            const isCurrentlyPremium = result.isPremium === true;
            const expiresAt = Number(result.premiumExpiresAt || 0);
            const userId = result.premiumUserId || null;
            const signature = result.premiumSignature || '';

            const isCacheValid = isCurrentlyPremium && 
              await verifyPremiumSignature(true, expiresAt, userId, signature);

            if (!isCacheValid) {
              setIsPremium(false);
            } else {
              setIsPremium(true);
            }
          });
        } else {
          setIsPremium(false);
        }
      }
    });

    return () => {
      unsubscribe();
      if (subUnsubscribe) {
        subUnsubscribe();
      }
    };
  }, []);

  const [isAcceptingInvite, setIsAcceptingInvite] = useState(false);
  const [inviteInputCode, setInviteInputCode] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [isGeneratingInvite, setIsGeneratingInvite] = useState(false);
  const [inviteDuration, setInviteDuration] = useState<number>(259200000); // 3 days default

  // Handle URL Invite Detection
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const inviteUid = params.get('invite');
    if (inviteUid && !incomingInviteData) {
      getUserProfile(inviteUid).then(profile => {
        if (profile) {
          setIncomingInviteData({ ...profile, uid: inviteUid });
          setIsInviteModalOpen(true);
        }
      }).catch(console.error);
    }
  }, [incomingInviteData]);

  const handleGenerateInviteCode = async () => {
    setIsGeneratingInvite(true);
    try {
      const result = await generateInviteCode(inviteDuration);
      if (result) {
        setUserProfile(prev => ({ ...prev, inviteCode: result.inviteCode, inviteCodeExpiresAt: result.inviteCodeExpiresAt }));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsGeneratingInvite(false);
    }
  };

  const handleRevokeInviteCode = async () => {
    try {
      await revokeInviteCode();
      setUserProfile(prev => ({ ...prev, inviteCode: null, inviteCodeExpiresAt: null }));
    } catch (e) {
      console.error(e);
    }
  };

  const handleApplyInviteCode = async () => {
    if (!inviteInputCode || inviteInputCode.length < 5) return;
    setInviteError('');
    setIsAcceptingInvite(true);
    try {
      const friendData = await getUserByInviteCode(inviteInputCode);
      if (friendData) {
        if (!user) {
          setIsAuthLoading(true);
          await signIn();
          setIsAuthLoading(false);
          // Don't auto add yet, just let them sign in, maybe next turn they can click apply
          setInviteError('Please sign in and click apply again.');
        } else {
          try {
            await acceptFriendInvite(friendData.uid, isPremium);
            setInviteInputCode('');
            setStatsTab('Friends');
            setIsInviteModalOpen(false);
            const profile = await getUserProfile(user.uid);
            setUserProfile(profile);
          } catch (e: any) {
            if (e.message && e.message.includes("limit of")) {
              setInviteError(isPremium 
                ? 'You have reached the maximum limit of 150 friends.'
                : 'You have reached the free limit of 10 friends. Please upgrade to Premium to add more!'
              );
            } else {
              setInviteError(e.message === "You cannot add this user." ? "You cannot add this user." : 'Failed to apply code.');
            }
          }
        }
      } else {
        setInviteError('Invalid or expired invitation code.');
      }
    } catch (e) {
      console.error(e);
      setInviteError('Failed to apply code. Please try again.');
    } finally {
      setIsAcceptingInvite(false);
    }
  };

  const handleAcceptInvite = async () => {
    if (!user) {
      setIsAuthLoading(true);
      try {
        await signIn();
      } catch (error) {
        console.error(error);
      } finally {
        setIsAuthLoading(false);
      }
      return;
    }
    if (incomingInviteData) {
      setIsAcceptingInvite(true);
      try {
        await acceptFriendInvite(incomingInviteData.uid, isPremium);
        setIsInviteModalOpen(false);
        setIncomingInviteData(null);
        // Clear param
        const url = new URL(window.location.href);
        url.searchParams.delete('invite');
        window.history.replaceState({}, document.title, url.toString());
        // Force refresh leaderboard
        setStatsTab('Friends');
        const profile = await getUserProfile(user.uid);
        setUserProfile(profile);
      } catch (e: any) {
        console.error(e);
        if (e.message && e.message.includes("limit of")) {
          alert(isPremium 
            ? 'You have reached the maximum limit of 150 friends.'
            : 'You have reached the free limit of 10 friends. Please upgrade to Premium to add more!'
          );
        } else if (e.message === "You cannot add this user.") {
          alert("You cannot add this user.");
        } else {
          alert("Failed to accept invitation.");
        }
      } finally {
        setIsAcceptingInvite(false);
      }
    }
  };

  // Fetch Leaderboard logic moved to UsageStats.tsx

  // Sync Daily Stats Data
  useEffect(() => {
     if (!FIREBASE_ENABLED || !user || !userProfile?.sharingPreferences?.isPublic) return;
     const dbTotal = (sites || []).reduce((sum, s) => sum + s.timeSpentToday, 0);
     if (dbTotal === 0) return;
     
     const topSite = [...sites]
        .filter(s => !s.isPermanentlyBlocked)
        .sort((a,b)=>b.timeSpentToday - a.timeSpentToday)[0]?.domain || '';

     const deepWorkMins = Math.floor(
       focusHistory
         .filter(h => h.startTime >= new Date().setHours(0,0,0,0) && h.mode === 'Focus' && h.completed)
         .reduce((acc, h) => acc + h.duration, 0) / 60
     );
     const friendCount = Math.max(0, friendsLeaderboard.length - 1);

     const timeout = setTimeout(() => {
         uploadDailySync(Math.floor(dbTotal / 60), topSite, deepWorkMins, friendCount).catch(console.error);
     }, 10000); // 10s debounce

     return () => clearTimeout(timeout);
  }, [sites, user, userProfile?.sharingPreferences?.isPublic, focusHistory, friendsLeaderboard.length]);


  // Global Stats Listener (Today's Data directly)
  useEffect(() => {
    if (!FIREBASE_ENABLED) return;
    const today = new Date().toISOString().split('T')[0];
    
    // Listen to all shards for today
    const q = query(
      collection(db, 'stats'),
      where(documentId(), '>=', `global_${today}_shard_0`),
      where(documentId(), '<=', `global_${today}_shard_9`)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      if (!snapshot.empty) {
        let totalSeconds = 0;
        let activeUsersCount = 0;
        const domainMap: Record<string, number> = {};

        snapshot.forEach(docSnap => {
          const data = docSnap.data();
          totalSeconds += data.totalSeconds || 0;
          activeUsersCount += data.activeUsersCount || 0;
          
          if (data.domains) {
            Object.entries(data.domains).forEach(([encodedDomain, seconds]) => {
              try {
                // Reversible decoding: Base64 back to original domain
                // Replace characters to reverse encoded mapping and pad for valid base64
                let base64 = encodedDomain.replace(/_/g, '/').replace(/-/g, '+');
                while (base64.length % 4 !== 0) base64 += '=';
                const domain = atob(base64);
                domainMap[domain] = (domainMap[domain] || 0) + (seconds as number);
              } catch (e) {
                // Fallback for older non-encoded data (if any) or corruption
                const fallback = encodedDomain.replace(/_/g, '.');
                domainMap[fallback] = (domainMap[fallback] || 0) + (seconds as number);
              }
            });
          }
        });

        const topSites = Object.entries(domainMap)
          .map(([domain, seconds]) => ({ 
            domain, 
            timeSpentToday: seconds 
          }))
          .sort((a, b) => b.timeSpentToday - a.timeSpentToday);

        setGlobalStats({ totalSeconds, activeUsersCount, topSites });
      } else {
        setGlobalStats({ totalSeconds: 0, activeUsersCount: 0, topSites: [], domains: {} });
      }
    });
    return () => unsubscribe();
  }, []);

  // Load Data from IndexedDB
  useEffect(() => {
    const loadData = async () => {
      const startTime = Date.now();
      lastLoadTime.current = startTime;
      
      isInternalUpdate.current = true;
      
      try {
        const [
          savedSites,
          savedSettings,
          savedRules,
          savedFocusHistory,
          savedHistory,
          savedSounds,
          savedTasks
        ] = await Promise.all([
          dbService.getSites(),
          dbService.getSettings(),
          dbService.getRules(),
          dbService.getFocusHistory(),
          dbService.getHistory(),
          dbService.getSounds(),
          dbService.getPomodoroTasks()
        ]);

        if (lastLoadTime.current !== startTime) return;

        let normalizedRules: UsageRule[] = savedRules.map(rule => {
          let behavior = rule.behavior;
          if (behavior?.redirectUrl) {
            const normRedirect = normalizeRedirectUrl(behavior.redirectUrl);
            if (normRedirect !== behavior.redirectUrl) {
              behavior = { ...behavior, redirectUrl: normRedirect };
            }
          }
          return {
            ...rule,
            websites: [...new Set(rule.websites.map(normalizeDomain))],
            behavior
          };
        });

        let countMasksUpdated = false;
        normalizedRules = normalizedRules.map(rule => {
          if (rule.behavior?.password && rule.behavior?.passwordValue && !rule.behavior?.passwordMasked) {
            countMasksUpdated = true;
            const plainPassword = rule.behavior.passwordValue;
            const hashedValue = hashPassword(plainPassword);
            return {
              ...rule,
              behavior: {
                ...rule.behavior,
                passwordValue: hashedValue,
                passwordMasked: true
              }
            };
          }
          return rule;
        });

        // If rules changed during normalization, save them back to IDB
        const needsSaving = JSON.stringify(savedRules) !== JSON.stringify(normalizedRules) || countMasksUpdated;
        if (needsSaving) {
          normalizedRules.forEach(rule => dbService.saveRule(rule));
        }

        let rulesToSet = [...normalizedRules];
        
        const quickBlocksRule = rulesToSet.find(r => r.id === 'quick-blocks');
        if (!quickBlocksRule) {
          const newRule: UsageRule = {
            id: 'quick-blocks',
            name: chrome?.i18n?.getMessage('quickBlocksRule') || 'Quick Blocks',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { blockNow: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          rulesToSet.push(newRule);
          dbService.saveRule(newRule);
        }

        const quickLimitsRule = rulesToSet.find(r => r.id === 'quick-limits');
        if (!quickLimitsRule) {
          const newRule: UsageRule = {
            id: 'quick-limits',
            name: chrome?.i18n?.getMessage('quickLimitsRule') || 'Daily Limits',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { manualSessionTimer: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          rulesToSet.push(newRule);
          dbService.saveRule(newRule);
        }

        setSites(savedSites);
        setSettings(savedSettings);
        setRules(rulesToSet);
        setFocusHistory(savedFocusHistory);
        setPomodoroTasks(savedTasks);
        setHistory(savedHistory);
        setCustomSounds(savedSounds);

        // DATA-009: Trigger background icon caching for offline reliability
        cacheMissingIcons(savedSites).catch(console.error);
        
        // Force a resize event to help Recharts recalculate dimensions in the side panel
        setTimeout(() => {
          window.dispatchEvent(new Event('resize'));
        }, 100);

        // Seed data for testing in web preview
        if (!IS_EXTENSION && savedFocusHistory.length === 0) {
          const now = Date.now();
          const hour = 3600 * 1000;
          const day = 24 * hour;
          
          if (savedHistory.length === 0) {
            const mockHistory: UsageHistory[] = Array.from({ length: 14 }, (_, i) => {
              const d = new Date();
              d.setDate(new Date().getDate() - (i + 1));
              const sites = [
                { domain: 'youtube.com', time: Math.floor(Math.random() * 7200) + 1200 },
                { domain: 'twitter.com', time: Math.floor(Math.random() * 3600) + 600 },
                { domain: 'chromewebstore.google.com', time: Math.floor(Math.random() * 5400) + 900 },
                { domain: 'facebook.com', time: Math.floor(Math.random() * 1800) + 300 },
                { domain: 'instagram.com', time: Math.floor(Math.random() * 2400) + 600 },
              ];
              return {
                date: d.toISOString().split('T')[0],
                totalTime: (sites || []).reduce((acc, s) => acc + s.time, 0),
                sites
              };
            });
            
            mockHistory.forEach(h => dbService.saveHistory(h));
            setHistory(mockHistory);
          }

          const seedFocusHistory: FocusHistory[] = [
            { id: 'fh1', startTime: now - (1 * hour), duration: 40 * 60, targetDuration: 40 * 60, mode: 'Focus', completed: true },
            { id: 'fh2', startTime: now - (2.5 * hour), duration: 35 * 60, targetDuration: 40 * 60, mode: 'Focus', completed: true },
            { id: 'fh3', startTime: now - (4 * hour), duration: 45 * 60, targetDuration: 45 * 60, mode: 'Focus', completed: true }
          ];
          setFocusHistory(seedFocusHistory);
        }
      } catch (error) {
        console.error("Failed to load data:", error);
      } finally {
        setTimeout(() => { 
          if (lastLoadTime.current === startTime) {
            isInternalUpdate.current = false; 
          }
        }, 100);
      }

      if (typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.get([STORAGE_KEYS.IS_FOCUS_MODE_ON], (result) => {
          if (result[STORAGE_KEYS.IS_FOCUS_MODE_ON] !== undefined) {
            setIsFocusModeOn(result[STORAGE_KEYS.IS_FOCUS_MODE_ON]);
          }
        });
      }
    };
    loadData();

    // Listen for updates from background script & DB
    const refreshFocusHistory = () => {
      dbService.getFocusHistory().then(history => {
        if (history) setFocusHistory(history);
      }).catch(() => {});
    };

    const refreshPomodoroTasks = () => {
      dbService.getPomodoroTasks().then(tasks => {
        if (tasks) setPomodoroTasks(tasks);
      }).catch(() => {});
    };

    const unsubscribe = dbService.onUpdate(() => {
      loadData();
    });

    const handleCustomEvent = () => refreshFocusHistory();
    const handleTaskEvent = () => refreshPomodoroTasks();
    window.addEventListener('focusHistoryUpdated', handleCustomEvent);
    window.addEventListener('pomodoroTasksUpdated', handleTaskEvent);

    let handleStorageChange: ((changes: any) => void) | null = null;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      handleStorageChange = (changes: any) => {
        if (changes[STORAGE_KEYS.FOCUS_SESSION] || changes['lastFocusHistoryUpdated']) {
          refreshFocusHistory();
        }
        if (changes[STORAGE_KEYS.IS_FOCUS_MODE_ON]?.newValue !== undefined) {
          isInternalUpdate.current = true;
          setIsFocusModeOn(Boolean(changes[STORAGE_KEYS.IS_FOCUS_MODE_ON].newValue));
          setTimeout(() => {
            isInternalUpdate.current = false;
          }, 100);
        }
        if (changes[STORAGE_KEYS.SETTINGS]?.newValue) {
          isInternalUpdate.current = true;
          setSettings(changes[STORAGE_KEYS.SETTINGS].newValue);
          setTimeout(() => {
            isInternalUpdate.current = false;
          }, 100);
        }
      };
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      unsubscribe();
      window.removeEventListener('focusHistoryUpdated', handleCustomEvent);
      window.removeEventListener('pomodoroTasksUpdated', handleTaskEvent);
      if (handleStorageChange && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, []);

  // Persistence to IndexedDB
  useEffect(() => {
    // In the extension, we use atomic patchSite calls to avoid overwriting usage stats
    // tracked by the background script (Dual-Writer race condition).
    // In the web/preview version, we still need this for local persistence.
    if (!IS_EXTENSION && sites.length > 0 && !isInternalUpdate.current) {
      dbService.saveSites(sites);
    }
  }, [sites]);

  // Sync changed rules to storage listener (to restart DNR processing)
  useEffect(() => {
    if (IS_EXTENSION && sites.length > 0 && typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.set({ lastUpdatedRules: Date.now() });
    }
  }, [sites, rules]);

  useEffect(() => {
    // History, settings and sync state are still safe with full save as they are not updated by background
    if (settings && !isInternalUpdate.current) {
      dbService.saveSettings(settings);
      if (typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.set({ 
          [STORAGE_KEYS.SETTINGS]: settings,
          [STORAGE_KEYS.WAKE_HOUR]: settings.wakeHour,
          [STORAGE_KEYS.SLEEP_HOUR]: settings.sleepHour,
          [STORAGE_KEYS.FOCUS_ALLOWED_SITES]: settings.focusAllowedSites,
          [STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED]: settings.isBlockAllExceptEnabled,
          [STORAGE_KEYS.SELECTED_SOUND]: settings.selectedSound,
          [STORAGE_KEYS.IS_SOUND_ENABLED]: settings.isSoundEnabled,
          [STORAGE_KEYS.SOUND_VOLUME]: settings.soundVolume,
          [STORAGE_KEYS.IS_VOICE_ENABLED]: settings.isVoiceEnabled,
          [STORAGE_KEYS.VOICE_URI]: settings.voiceURI,
        });
      }
    }
  }, [settings]);

  // Apply selected theme (dark default, light, or system) and track OS changes in system mode
  useEffect(() => {
    const activeTheme = normalizeThemePreference(settings?.theme);
    applyThemeToDocument(activeTheme);
    if (settings?.theme) {
      cacheTheme(activeTheme);
    }
    if (activeTheme !== 'system' || typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = () => {
      applyThemeToDocument('system');
    };
    mq.addEventListener('change', handleSystemChange);
    return () => mq.removeEventListener('change', handleSystemChange);
  }, [settings?.theme]);



  // Real usage tracking simulation (only in dev/preview, background.js handles this in extension)
  useEffect(() => {
    if (IS_EXTENSION) return;
    
    // Fake mutator removed to optimize UI thread CPU usage as per investigation.
    // In dev environment, UI will remain static unless manually edited.
  }, []);

  // Keep a ref to latest sites for the sync interval to avoid resetting it constantly
  const latestSites = useRef(sites);
  useEffect(() => {
    latestSites.current = sites;
  }, [sites]);

  // Periodic Sync to Server
  useEffect(() => {
    if (!user) return;

    const sync = async () => {
      const syncData = await dbService.getSyncData();
      const lastSyncStr = syncData.lastSyncTimestamp;
      const lastSync = new Date(lastSyncStr || 0).getTime();
      const now = Date.now();
      const state = await dbService.getSyncState();

      if (syncData.totalSpent > 0 && (!lastSync || now - lastSync >= 24 * 60 * 60 * 1000)) {
        // Fetch remote config for latest adult domains blacklist
        let remoteAdultDomains = ADULT_DOMAINS;
        try {
          const configSnap = await getDoc(doc(db, 'config', 'global'));
          if (configSnap.exists()) {
            const remoteList = configSnap.data().adultDomains;
            if (Array.isArray(remoteList)) {
              remoteAdultDomains = Array.from(new Set([...ADULT_DOMAINS, ...remoteList]));
            }
          }
        } catch (e) {
          console.warn('Failed to fetch remote config', e);
        }

        // Anonymous sync for global rankings (domain-level)
        const payload = latestSites.current.map(s => ({ domain: s.domain, seconds: s.timeSpentToday }));
        const todayStr = new Date().toISOString().split('T')[0];
        const shouldIncrementUser = state.lastActiveUserSyncDate !== todayStr;

        await submitAnonymousDailyUsage(payload, syncData.totalSpent, state.syncId || '', shouldIncrementUser, remoteAdultDomains);
        
        // Update local sync state
        await dbService.saveSyncState({
          ...state,
          lastSyncTimestamp: new Date().toISOString(),
          lastActiveUserSyncDate: todayStr
        });
      }
    };

    const interval = setInterval(sync, 60000); // Check every minute
    return () => clearInterval(interval);
  }, [user]);

  const exportData = async () => {
    const data = {
      sites,
      settings,
      timestamp: new Date().toISOString(),
      version: '1.0.0'
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `focus-data-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const resetData = async () => {
    setConfirmModal({
      isOpen: true,
      title: t('resetAllData'),
      message: t('resetDataWarning'),
      onConfirm: async () => {
        await dbService.clearAll();
        window.location.reload();
      }
    });
  };

  const handleAddSite = async () => {
    if (!newSiteDomain) return;
    
    const domain = newSiteDomain.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
    if (!domain) return;

    const newSite: TrackedSite = {
      id: Math.random().toString(36).substr(2, 9),
      domain,
      icon: `https://icon.horse/icon/${domain}`,
      timeSpentToday: 0,
      dailyLimit: null,
      isPermanentlyBlocked: false,
      blockDuringFocusMode: true,
      blockingMethod: 'Standard',
      streak: 0,
      percentChange: 0
    };

    setSites(prev => [...prev, newSite]);
    await dbService.saveSite(newSite);

    // DATA-010: Cache icon for newly added site
    cacheMissingIcons([newSite]).catch(console.error);

    setIsAddSiteOpen(false);
    setNewSiteDomain('');
  };

  const toggleStrictMode = (enabled: boolean) => {
    if (!enabled && settings?.strictMode) {
      // Start countdown to disable
      setStrictModeCountdown(10); // 10 seconds for demo, can be 60
    } else {
      setSettings(prev => prev ? { ...prev, strictMode: enabled } : null);
    }
  };

  useEffect(() => {
    if (strictModeCountdown !== null && strictModeCountdown > 0) {
      const timer = setTimeout(() => setStrictModeCountdown(prev => prev! - 1), 1000);
      return () => clearTimeout(timer);
    } else if (strictModeCountdown === 0) {
      setSettings(prev => prev ? { ...prev, strictMode: false } : null);
      setStrictModeCountdown(null);
    }
  }, [strictModeCountdown]);

  const getPeriodText = () => {
    if (timeFilter === 'Today') {
      if (currentDateOffset === 0) return t('todayFilter') || 'Today';
      if (currentDateOffset === -1) return 'Yesterday';
      const d = new Date();
      d.setDate(d.getDate() + currentDateOffset);
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    if (timeFilter === 'Week') {
      if (currentDateOffset === 0) return t('thisWeekFilter') || 'This Week';
      if (currentDateOffset === -1) return t('lastWeekFilter') || 'Last Week';
      return (t('weeksAgoFilter') || '{N} Weeks Ago').replace('{N}', Math.abs(currentDateOffset));
    }
    if (timeFilter === 'Month') {
      if (currentDateOffset === 0) return t('thisMonthFilter') || 'This Month';
      if (currentDateOffset === -1) return t('lastMonthFilter') || 'Last Month';
      const d = new Date();
      d.setMonth(d.getMonth() + currentDateOffset);
      return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    }
    if (timeFilter === 'Custom') {
      if (!startDate) return 'Custom Range';
      const sd = new Date(startDate);
      const userTimezoneOffset = sd.getTimezoneOffset() * 60000;
      const adjustedStart = new Date(sd.getTime() + userTimezoneOffset);
      const startText = adjustedStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      
      if (!endDate || startDate === endDate) {
        return adjustedStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      }
      
      const ed = new Date(endDate);
      const adjustedEnd = new Date(ed.getTime() + userTimezoneOffset);
      const endText = adjustedEnd.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      return `${startText} - ${endText}`;
    }
    return t('todayFilter') || 'Today';
  };

  const handlePrevPeriod = () => {
    if (timeFilter === 'Custom' && startDate && endDate) {
      const sd = new Date(startDate);
      const ed = new Date(endDate);
      const diff = ed.getTime() - sd.getTime();
      const day = 24 * 3600 * 1000;
      const duration = diff > 0 ? diff + day : day;
      
      sd.setTime(sd.getTime() - duration);
      ed.setTime(ed.getTime() - duration);
      
      setStartDate(sd.toISOString().split('T')[0]);
      setEndDate(ed.toISOString().split('T')[0]);
    } else {
      setCurrentDateOffset(prev => prev - 1);
    }
  };

  const handleNextPeriod = () => {
    if (timeFilter === 'Custom' && startDate && endDate) {
      const sd = new Date(startDate);
      const ed = new Date(endDate);
      const diff = ed.getTime() - sd.getTime();
      const day = 24 * 3600 * 1000;
      const duration = diff > 0 ? diff + day : day;
      
      sd.setTime(sd.getTime() + duration);
      ed.setTime(ed.getTime() + duration);
      
      setStartDate(sd.toISOString().split('T')[0]);
      setEndDate(ed.toISOString().split('T')[0]);
    } else {
      setCurrentDateOffset(prev => prev + 1);
    }
  };



  const formatTime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const formatTimer = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // --- Page Renderers ---
  
  const getSiteBlockingMethods = (site: TrackedSite) => {
    const methods = new Set<string>();
    if (site.isPermanentlyBlocked) methods.add('Permanent');
    if (site.dailyLimit && site.timeSpentToday >= site.dailyLimit) methods.add('Daily');
    
    const activeRules = rules.filter(r => r.isEnabled && r.websites.some(w => isDomainMatch(w, site.domain)));
    for (const rule of activeRules) {
      if (rule.methods.blockNow) methods.add('Manual');
      if (rule.methods.schedules?.length) methods.add('Scheduled');
      if (rule.methods.dailyLimits) methods.add('RuleDaily');
      if (rule.methods.sessionLimit) methods.add('Session');
      if (rule.methods.challengeGate) methods.add('Challenge');
      if (rule.methods.interruptMode) methods.add('Interrupt');
    }
    return Array.from(methods);
  };

  

  

  

  

  

  



  
  const contextValue = {
    ...{
      focusSession,
      breakDuration,
      setFocusSession,
      countdownPhase,
      startSession,
      resetSession,
      setIsBreak,
      setCountdownPhase,
      setBreakDuration,
      updateSettings,
      isSoundEnabled,
      isVoiceEnabled,
      voiceURI,
      increaseUsageScore,
      soundVolume: settings?.soundVolume ?? 0.5,
      selectedSound,
      isBlockAllExceptEnabled,
      focusAllowedSites,
      toggleStrictMode,
      exportData,
      resetData,
      rangeSites,
      trendData,
      effectiveGlobalStats,
      handlePrevPeriod,
      getPeriodText,
      handleNextPeriod,
      formatTime,
      wakingHourData,
      totalTimeToday,
      activeDates,
      barData,
      topSites
    },
    pomodoroTasks,
    setPomodoroTasks,
    statsTab,
    setStatsTab,
    timeFilter,
    setTimeFilter,
    currentDateOffset,
    setCurrentDateOffset,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    isDatePickerOpen,
    setIsDatePickerOpen,
    limitsTab,
    setLimitsTab,
    showPremiumModal,
    setShowPremiumModal,
    sites,
    setSites,
    rules,
    setRules,
    selectedRuleId,
    setSelectedRuleId,
    settings,
    setSettings,
    customSounds,
    setCustomSounds,
    isFocusModeOn,
    setIsFocusModeOn,
    isFocusSetupModalOpen,
    setIsFocusSetupModalOpen,
    history,
    setHistory,
    focusHistory,
    setFocusHistory,
    showBlockedOverlay,
    setShowBlockedOverlay,
    isRudeMode,
    setIsRudeMode,
    frictionText,
    setFrictionText,
    selectedSiteId,
    setSelectedSiteId,
    blockedDomain,
    setBlockedDomain,
    friendsLeaderboard,
    setFriendsLeaderboard,
    shouldFlickerInvite,
    setShouldFlickerInvite,
    incomingInviteData,
    setIncomingInviteData,
    isInviteModalOpen,
    setIsInviteModalOpen,
    user,
    setUser,
    isAuthReady,
    userProfile,
    setUserProfile,
    isPremium,
    setIsPremium,
    devPremiumBypass: IS_EXTENSION_DEV ? devPremiumBypass : undefined,
    setDevPremiumBypass: IS_EXTENSION_DEV ? setDevPremiumBypass : () => {},
    isAuthLoading,
    setIsAuthLoading,
    isSharingLoading,
    setIsSharingLoading,
    globalStats,
    setGlobalStats,
    copySuccess,
    setCopySuccess,
    isAddSiteOpen,
    setIsAddSiteOpen,
    newSiteDomain,
    setNewSiteDomain,
    confirmModal,
    setConfirmModal,
    strictModeCountdown,
    setStrictModeCountdown,
    isAcceptingInvite,
    setIsAcceptingInvite,
    inviteInputCode,
    setInviteInputCode,
    inviteError,
    setInviteError,
    isGeneratingInvite,
    setIsGeneratingInvite,
    inviteDuration,
    setInviteDuration
  };

  if (location.pathname === '/timeline') {
    return (
      <AppContext.Provider value={contextValue}>
        <TimelineSheet />
      </AppContext.Provider>
    );
  }

  if (location.pathname === '/settings') {
    return (
      <AppContext.Provider value={contextValue}>
        <SettingsPage />
      </AppContext.Provider>
    );
  }

  const handleOpenSettingsTab = () => {
    if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
      const settingsUrl = chrome.runtime.getURL('index.html#/settings');
      if (chrome.tabs.query) {
        chrome.tabs.query({ url: chrome.runtime.getURL('index.html*') }, (tabs) => {
          const existing = tabs?.find((tab) => tab.url?.includes('#/settings'));
          if (existing?.id !== undefined) {
            chrome.tabs.update(existing.id, { active: true });
            if (existing.windowId !== undefined && chrome.windows?.update) {
              chrome.windows.update(existing.windowId, { focused: true });
            }
          } else {
            chrome.tabs.create({ url: settingsUrl });
          }
        });
      } else {
        chrome.tabs.create({ url: settingsUrl });
      }
    } else {
      navigate('/settings');
    }
  };

  const isGuardianRoute = location.pathname === '/guardian';

  return (
    <AppContext.Provider value={contextValue}>

    <div className="min-h-screen bg-slate-100 dark:bg-black text-slate-800 dark:text-zinc-100 font-sans selection:bg-emerald-100 selection:text-emerald-900">
      {/* Sidepanel Container */}
      <div
        ref={dashboardRef}
        className={cn(
          "max-w-[400px] mx-auto bg-slate-100 dark:bg-zinc-950 shadow-2xl flex flex-col relative",
          isGuardianRoute ? "h-screen overflow-hidden" : "min-h-screen"
        )}
      >
        
        {/* Top Bar */}
        <header className="px-4 sm:px-6 pt-6 pb-4 space-y-4 sticky top-0 bg-slate-100/80 dark:bg-zinc-950/80 backdrop-blur-md z-50 shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center text-white">
                <Shield size={20} />
              </div>
              <h1 className="text-xl font-black tracking-tight italic">Focus</h1>
            </div>
            <div className="flex items-center gap-3">
              {focusSession.isActive && (
                <div 
                  onClick={() => {
                    navigate('/deep-work');
                  }}
                  className="flex items-center gap-2 bg-emerald-500/10 dark:bg-emerald-500/20 px-3 py-1.5 rounded-full border border-emerald-500/20 cursor-pointer hover:bg-emerald-500/20 transition-all"
                >
                  <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-[10px] font-black font-mono text-emerald-600 dark:text-emerald-400">
                    {Math.floor(focusSession.remainingTime / 60)}:{Math.floor(focusSession.remainingTime % 60).toString().padStart(2, '0')}
                  </span>
                </div>
              )}
              
              {FEATURE_FLAGS.ENABLE_PREMIUM && (isPremium ? (
                <button 
                  onClick={() => navigate('/premium')}
                  className="flex items-center justify-center w-8 h-8 bg-amber-500/10 border border-amber-500/20 rounded-full hover:bg-amber-500/20 transition-all cursor-pointer group"
                  title="Premium Mode Active"
                >
                  <Crown size={14} className="text-amber-500 animate-pulse group-hover:scale-110 transition-transform" />
                </button>
              ) : (
                <button 
                  onClick={() => navigate('/premium')}
                  className="flex items-center justify-center w-8 h-8 bg-slate-200 dark:bg-zinc-800 rounded-full border border-slate-300 dark:border-zinc-700 group hover:bg-slate-300 dark:hover:bg-zinc-700 transition-all cursor-pointer"
                  title={t("premiumTitle") || "Premium"}
                >
                  <Crown size={14} className="text-amber-500 group-hover:scale-110 transition-transform" />
                </button>
              ))}

              <button
                type="button"
                onClick={handleOpenSettingsTab}
                className="flex items-center justify-center w-8 h-8 bg-slate-200/80 dark:bg-zinc-800 rounded-full border border-slate-300/80 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 hover:bg-slate-300 dark:hover:bg-zinc-700 hover:text-slate-900 dark:hover:text-white transition-all cursor-pointer group"
                title={t("settingsTab") || "Settings"}
                aria-label={t("settingsTab") || "Settings"}
              >
                <SettingsIcon size={15} className="group-hover:rotate-45 transition-transform duration-200" />
              </button>
            </div>
          </div>
        </header>

        {showNanoBanner && (
          <div className="mx-4 mt-2 rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/90 dark:bg-emerald-950/40 px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] text-emerald-800 dark:text-emerald-200 shrink-0">
            <div className="min-w-0 flex-1">
              <div className="font-semibold truncate">
                {nanoBannerProgress === 100
                  ? 'On-device Gemini Nano ready'
                  : `Downloading local AI model${
                      nanoBannerProgress !== null ? ` (${nanoBannerProgress}%)` : '...'
                    }`}
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-emerald-200/70 dark:bg-emerald-900">
                <div
                  className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400 transition-all duration-200"
                  style={{ width: `${Math.max(6, nanoBannerProgress ?? 8)}%` }}
                />
              </div>
            </div>
            <button
              type="button"
              onClick={dismissNanoBanner}
              aria-label="Dismiss local AI download notice"
              className="p-1 rounded-md text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-emerald-100 cursor-pointer shrink-0"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Friends Onboarding Banner */}
        {(() => {
          const friendCount = (friendsLeaderboard || []).filter((f: any) => !f.isMe).length;
          const showFriendsBanner = FEATURE_FLAGS.ENABLE_FRIENDS_INVITE_BANNER && isAtLeastOneDayOld && friendCount === 0 && location.pathname === '/' && statsTab === 'Personal';

          if (!showFriendsBanner) return null;

          return (
            <div className="mx-4 sm:mx-6 mb-4 p-3.5 bg-emerald-50/60 dark:bg-emerald-950/10 border border-emerald-100/80 dark:border-emerald-900/20 rounded-xl flex items-center justify-between gap-3 text-xs animate-in fade-in slide-in-from-top-4 duration-300">
              <div className="flex items-center gap-2.5 text-slate-600 dark:text-zinc-300">
                <Users size={16} className="text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
                <span className="font-medium">
                  {t("didYouKnowFriends") || "Did you know? You can focus with your friends"}
                </span>
              </div>
              <button
                onClick={() => {
                  navigate('/');
                  setStatsTab('Friends');
                  setShouldFlickerInvite(true);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-800 font-bold text-[10px] uppercase tracking-wider rounded-lg shadow-sm active:scale-95 transition-all cursor-pointer flex-shrink-0"
              >
                <span>{t("showMe") || "Show me"}</span>
                <ChevronRight size={10} />
              </button>
            </div>
          );
        })()}

        {/* Content Area */}
        <main
          className={cn(
            "flex-1",
            isGuardianRoute
              ? "min-h-0 flex flex-col overflow-hidden px-0 pb-[65px]"
              : "px-4 sm:px-6 pb-24 overflow-y-auto custom-scrollbar"
          )}
        >
          
          <AnimatePresence mode="wait">
            <Routes>
              <Route path="/" element={
                 <motion.div key="usage-stats" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>
                   <UsageStats />
                 </motion.div>
              } />
              <Route path="/guardian" element={
                 <motion.div key="guardian-ai" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }} className="flex-1 min-h-0 h-full flex flex-col">
                   <GuardianAI />
                 </motion.div>
              } />
              <Route path="/deep-work" element={
                 <motion.div key="deep-work" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>
                   <DeepWork />
                 </motion.div>
              } />
              <Route path="/limits" element={
                 <motion.div key="limits" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }} className="w-full">
                   {FEATURE_FLAGS.ENABLE_USAGE_LIMITS ? <UsageLimits /> : <UsageStats />}
                 </motion.div>
              } />
              <Route path="/rules" element={
                 <motion.div key="rules" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }} className="w-full">
                   {FEATURE_FLAGS.ENABLE_USAGE_LIMITS ? <RuleEditor /> : <UsageStats />}
                 </motion.div>
              } />
              <Route path="/premium" element={
                 <motion.div key="premium" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>
                   {FEATURE_FLAGS.ENABLE_PREMIUM ? <Premium /> : <UsageStats />}
                 </motion.div>
              } />
              <Route path="/timeline" element={
                 <motion.div key="timeline" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>
                   <TimelineSheet />
                 </motion.div>
              } />
            </Routes>
          </AnimatePresence>
        </main>

        {/* Navigation Bar */}
        <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[400px] bg-slate-100/90 dark:bg-zinc-950/90 backdrop-blur-xl border-t border-slate-200 dark:border-zinc-800 px-4 sm:px-6 py-2 flex items-center justify-between z-50">
          <NavButton 
            active={location.pathname === '/'} 
            onClick={() => {
              if (location.pathname === '/') {
                setStatsTab('Personal');
              } else {
                navigate('/');
              }
              setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
            }} 
            icon={<BarChart3 size={22} />} 
            label={t("usageStats") || "Usage Stats"} 
          />
          <NavButton 
            active={location.pathname === '/guardian'} 
            onClick={() => navigate('/guardian')} 
            icon={<MessageSquare size={22} />} 
            label="Guardian AI" 
          />
          <NavButton 
            active={location.pathname === '/deep-work'} 
            onClick={() => navigate('/deep-work')} 
            icon={<Timer size={22} />} 
            label={t("deepWork") || "Deep Work"} 
          />
        </nav>


        
        {isFocusModeOn && location.pathname !== '/deep-work' && (
          <div className="absolute top-0 left-0 w-full h-1 bg-emerald-500 z-50 animate-pulse" />
        )}



        <Modal 
          isOpen={isDatePickerOpen} 
          onClose={() => setIsDatePickerOpen(false)} 
          title={t("selectTimePeriod")}
        >
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              {(['Today', 'Week', 'Month'] as const).map(filter => (
                <button
                  key={filter}
                  onClick={() => {
                    setTimeFilter(filter);
                    setCurrentDateOffset(0);
                    setIsDatePickerOpen(false); // Close modal automatically
                  }}
                  className={cn(
                    "px-3 py-2 rounded-xl text-xs font-bold transition-all",
                    timeFilter === filter && currentDateOffset === 0
                      ? "bg-emerald-500 text-white shadow-lg shadow-emerald-500/20"
                      : "bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-300 dark:hover:bg-zinc-700"
                  )}
                >
                  {filter === 'Week' ? (t('thisWeekFilter') || 'This Week') : filter === 'Month' ? (t('thisMonthFilter') || 'This Month') : (t('todayFilter') || 'Today')}
                </button>
              ))}
            </div>
            
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200 dark:border-zinc-800"></div>
              </div>
              <div className="relative flex justify-center text-[10px] uppercase font-bold tracking-widest">
                <span className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 px-2 text-zinc-400">{t("orPickARange")}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest px-1">{t("startDate")}</label>
                <input 
                  type="date" 
                  className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-emerald-500 text-slate-800 dark:text-zinc-100"
                  value={startDate || ''}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setTimeFilter('Custom');
                  }}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest px-1">{t("endDate")}</label>
                <input 
                  type="date" 
                  className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-emerald-500 text-slate-800 dark:text-zinc-100"
                  value={endDate || ''}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setTimeFilter('Custom');
                  }}
                />
              </div>
            </div>
          </div>
        </Modal>

        <Modal 
          isOpen={isAddSiteOpen} 
          onClose={() => setIsAddSiteOpen(false)} 
          title={t("addNewSite")}
        >
          <div className="space-y-4">
            <div>
              <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block mb-2">{t("domainName")}</label>
              <input 
                type="text" 
                value={newSiteDomain}
                onChange={(e) => setNewSiteDomain(e.target.value)}
                placeholder={t("domainPlaceholder")}
                className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border-none rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-emerald-500 font-bold"
              />
            </div>
            <Button onClick={handleAddSite} className="w-full py-4 mt-4">
              {t("addSite")}
            </Button>
          </div>
        </Modal>

        <Modal 
          isOpen={confirmModal.isOpen} 
          onClose={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))} 
          title={confirmModal.title}
        >
          <div className="space-y-6">
            <p className="text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
              {confirmModal.message}
            </p>
            <div className="flex gap-3">
              <Button 
                variant="ghost" 
                className="flex-1" 
                onClick={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
              > {t("cancel") || "Cancel"} </Button>
              <Button 
                variant="danger" 
                className="flex-1" 
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal(prev => ({ ...prev, isOpen: false }));
                }}
              > {t("confirm") || "Confirm"} </Button>
            </div>
          </div>
        </Modal>

        <Modal
          isOpen={isFocusSetupModalOpen}
          onClose={() => setIsFocusSetupModalOpen(false)}
          title={t("reviewAllowedSites")}
        >
          <div className="space-y-6">
            <p className="text-xs text-slate-500 leading-relaxed font-medium">
              <span className="text-rose-500 font-black uppercase tracking-tighter mr-1">{t("warningStr")}</span>
              {t("focusModeWarningDesc")}
            </p>

            <div className="space-y-4">
              <div className="flex items-center justify-between p-4 bg-emerald-50/50 dark:bg-emerald-500/5 rounded-2xl border border-emerald-100 dark:border-emerald-500/20">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 flex items-center justify-center text-emerald-500 shadow-sm">
                    <ShieldOff size={16} />
                  </div>
                  <span className="text-sm font-black tracking-tight">{t("blockAllSitesExcept")}</span>
                </div>
                <button 
                  onClick={() => updateSettings({ isBlockAllExceptEnabled: !isBlockAllExceptEnabled })}
                  className={cn(
                    "w-10 h-5 rounded-full relative transition-all",
                    isBlockAllExceptEnabled ? "bg-emerald-500" : "bg-zinc-300"
                  )}
                >
                  <div className={cn(
                    "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
                    isBlockAllExceptEnabled ? "left-6" : "left-1"
                  )} />
                </button>
              </div>

              <div className={cn(
                "space-y-2 transition-all duration-300",
                isBlockAllExceptEnabled ? "" : "opacity-50 grayscale pointer-events-none select-none"
              )}>
                <div className="flex items-center justify-between px-1">
                  <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest">
                    {t("allowedDomains")}
                  </label>
                  {isBlockAllExceptEnabled && focusAllowedSites.length === 0 && (
                    <span className="text-[8px] font-black text-rose-500 uppercase animate-pulse">{t("atLeastOneRequired")}</span>
                  )}
                </div>
                <textarea 
                  value={focusAllowedSites.join('\n')}
                  onChange={(e) => updateSettings({ focusAllowedSites: e.target.value.split('\n').map(s => s.trim()).filter(Boolean) })}
                  placeholder={t("googleDocsPlaceholder")}
                  className="w-full h-32 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 p-4 rounded-2xl border-2 border-transparent focus:border-emerald-500/50 outline-none text-xs font-mono transition-all resize-none shadow-inner"
                />
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <Button 
                variant="primary" 
                className="flex-1 py-4 text-lg font-black tracking-tight"
                disabled={isBlockAllExceptEnabled && focusAllowedSites.length === 0}
                onClick={() => {
                  setIsFocusSetupModalOpen(false);
                  startSession(true);
                }}
              > {t("startFocusedSession") || "Start Focused Session"} </Button>
            </div>
          </div>
        </Modal>

        <Modal
          isOpen={FEATURE_FLAGS.ENABLE_PREMIUM && showPremiumModal}
          onClose={() => setShowPremiumModal(false)}
          title={t("premiumFeatureTitle") || "Premium Feature"}
        >
          <div className="space-y-6">
            <div className="flex flex-col items-center text-center space-y-4 py-4">
              <div className="w-16 h-16 bg-amber-500/10 rounded-full flex items-center justify-center text-amber-500 mb-2">
                <Crown size={32} />
              </div>
              <p className="text-slate-600 dark:text-zinc-400 text-sm font-medium">
                {t("premiumFeatureDescExtra") || "This feature requires Focus Premium. Upgrade to unlock unlimited friends, private modes, unlimited rules, custom sounds, strict mode, and more!"}
              </p>
            </div>
            
            <div className="flex gap-3">
              <Button 
                variant="outline" 
                className="flex-1 rounded-xl"
                onClick={() => setShowPremiumModal(false)}
              >
                {t("maybeLater")}
              </Button>
              <Button 
                variant="primary" 
                className="flex-[2] rounded-xl bg-amber-500 hover:bg-amber-600 text-white shadow-lg shadow-amber-500/20 border-none"
                onClick={() => {
                  setShowPremiumModal(false);
                  navigate('/premium');
                }}
              > {t("viewPremium") || "View Premium"} </Button>
            </div>
          </div>
        </Modal>

        <Modal 
          isOpen={isInviteModalOpen} 
          onClose={() => {
            setIsInviteModalOpen(false);
            setIncomingInviteData(null);
          }} 
          title={incomingInviteData ? "New Invite" : "Invite Friends"}
        >
          {incomingInviteData ? (
            <div className="flex flex-col items-center space-y-6 py-8">
              <div className="relative">
                <img 
                  src={incomingInviteData.photoURL || 'https://www.gravatar.com/avatar/?d=mp'} 
                  alt={incomingInviteData.displayName} 
                  className="w-24 h-24 rounded-full border-4 border-emerald-500 shadow-xl"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute -bottom-2 -right-2 bg-emerald-500 text-white p-2 rounded-full shadow-lg">
                  <UserPlus size={20} />
                </div>
              </div>
              
              <div className="text-center space-y-2">
                <h3 className="font-black text-xl tracking-tight">
                  {t("invitedYou", { USER: incomingInviteData.displayName || "" })}
                </h3>
                <p className="text-sm text-slate-500 max-w-[280px] mx-auto">
                  {t("joinFocusSquad")}
                </p>
              </div>

              <div className="w-full flex gap-3">
                <Button 
                  variant="outline" 
                  className="flex-1"
                  onClick={() => {
                    setIsInviteModalOpen(false);
                    setIncomingInviteData(null);
                    const url = new URL(window.location.href);
                    url.searchParams.delete('invite');
                    window.history.replaceState({}, document.title, url.toString());
                  }}
                > {t("decline") || "Decline"} </Button>
                <Button 
                  variant="primary" 
                  className="flex-1 disabled:opacity-70"
                  disabled={isAcceptingInvite}
                  onClick={handleAcceptInvite}
                >
                  {isAcceptingInvite ? (
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  ) : null}
                  {isAcceptingInvite ? t('accepting') : t('acceptInvite')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-stretch space-y-6 py-4">
              <div className="w-full space-y-3">
                <h3 className="font-black text-sm tracking-tight text-slate-800 dark:text-white mb-2">{t("haveInvitationCode")}</h3>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      placeholder={t("enterInviteCode")}
                      value={inviteInputCode}
                      onChange={(e) => {
                        setInviteInputCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''));
                        setInviteError('');
                      }}
                      maxLength={15}
                      className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-800 border border-slate-300 dark:border-zinc-700 rounded-xl px-4 py-3.5 text-sm font-bold text-slate-800 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 border-slate-300"
                    />
                  </div>
                  <Button 
                    disabled={inviteInputCode.length < 5 || isAcceptingInvite}
                    onClick={handleApplyInviteCode}
                    className="py-3.5 px-6 shrink-0 shadow-sm"
                  >
                    {isAcceptingInvite ? (
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin inline-block"></div>
                    ) : (t('apply') || 'Apply')}
                  </Button>
                </div>
                {inviteError && <p className="text-xs font-bold text-red-500 px-1">{inviteError}</p>}
              </div>

              <div className="w-full h-px bg-slate-200 dark:bg-zinc-800" />
              
              <div className="w-full space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-black text-sm tracking-tight text-slate-800 dark:text-white">{t("yourInviteCode")}</h3>
                  {userProfile?.inviteCode && (
                    <button onClick={handleRevokeInviteCode} className="text-xs font-bold text-red-500 hover:text-red-600 transition-colors">
                      {t("revokeNow")}
                    </button>
                  )}
                </div>

                {userProfile?.inviteCode && (!userProfile?.inviteCodeExpiresAt || Date.now() < userProfile.inviteCodeExpiresAt) ? (
                  <div className="space-y-3">
                    <div className="p-4 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-500/20 rounded-xl flex items-center justify-between">
                      <div>
                        <div className="font-mono font-bold text-lg text-emerald-700 dark:text-emerald-400 tracking-wider select-text cursor-text">
                          {userProfile.inviteCode}
                        </div>
                        {userProfile.inviteCodeExpiresAt && (
                          <div className="text-[10px] text-emerald-600/70 font-semibold mt-1">
                            Expires {new Date(userProfile.inviteCodeExpiresAt).toLocaleString()}
                          </div>
                        )}
                      </div>
                      <button 
                        onClick={() => {
                          const msg = t("inviteShareMessage", { CODE: userProfile.inviteCode, code: userProfile.inviteCode });
                          navigator.clipboard.writeText(msg);
                          setCopySuccess(true);
                          setTimeout(() => setCopySuccess(false), 2000);
                        }}
                        className="p-2.5 bg-white dark:bg-emerald-900/40 rounded-lg shadow-sm border border-emerald-100 dark:border-emerald-800 text-emerald-600 hover:scale-105 active:scale-95 transition-all"
                        title={t("copyCode")}
                      >
                        {copySuccess ? <Check size={18} /> : <Copy size={18} />}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="bg-white shadow-sm dark:shadow-none dark:bg-zinc-800/50 p-4 rounded-xl border border-slate-200 dark:border-zinc-800">
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2">{t("duration")}</label>
                      <select 
                        value={inviteDuration}
                        onChange={(e) => setInviteDuration(Number(e.target.value))}
                        className="w-full bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 border border-slate-300 dark:border-zinc-700 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-600 dark:text-zinc-300 focus:outline-none focus:border-emerald-500"
                      >
                        <option value={1800000}>{t("minutes30")}</option>
                        <option value={21600000}>{t("hours6")}</option>
                        <option value={86400000}>{t("hours24")}</option>
                        <option value={259200000}>{t("days3")}</option>
                        <option value={604800000}>{t("days7")}</option>
                      </select>
                    </div>
                    <Button 
                      variant="primary" 
                      className="w-full py-4 text-sm font-bold shadow-lg shadow-emerald-500/20"
                      onClick={handleGenerateInviteCode}
                      disabled={isGeneratingInvite}
                    >
                      {isGeneratingInvite ? t('generating') : t('generateInviteCode')}
                    </Button>
                  </div>
                )}
              </div>
            </div>
        )}
      </Modal>

        <AnimatePresence>
          {selectedSiteId && (
            <motion.div 
              initial={{ opacity: 0, y: 100 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 100 }}
              className="absolute inset-0 bg-slate-100 dark:bg-zinc-950 z-[110] flex flex-col p-6 overflow-y-auto custom-scrollbar"
            >
              <div className="flex items-center justify-between mb-8">
                <button onClick={() => setSelectedSiteId(null)} className="p-2 -ml-2 text-zinc-400 hover:text-slate-800 dark:hover:text-white">
                  <ChevronRight size={24} className="rotate-180" />
                </button>
                <h2 className="text-lg font-black tracking-tight">{t("siteDetails")}</h2>
                <div className="w-10" />
              </div>

              {(() => {
                const site = sites.find(s => s.id === selectedSiteId);
                if (!site) return null;

                // Calculate actual historical data for this week (Monday to Sunday)
                const startOfWeek = new Date();
                startOfWeek.setHours(12, 0, 0, 0); // avoid DST issues
                const currentDay = startOfWeek.getDay();
                const diffDays = startOfWeek.getDate() - currentDay + (currentDay === 0 ? -6 : 1);
                startOfWeek.setDate(diffDays);

                const weekDatesValues = Array.from({ length: 7 }, (_, i) => {
                  const d = new Date(startOfWeek);
                  d.setDate(d.getDate() + i);
                  const pad = (n: number) => n.toString().padStart(2, '0');
                  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
                });

                const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
                const padDateValue = (n: number) => n.toString().padStart(2, '0');
                const todayStrFormatted = `${new Date().getFullYear()}-${padDateValue(new Date().getMonth() + 1)}-${padDateValue(new Date().getDate())}`;

                const weeklyData = weekdays.map((dayName, idx) => {
                  const targetDate = weekDatesValues[idx];
                  
                  // Query site time from historical logs
                  const entry = (history || []).find(h => h.date === targetDate);
                  let timeVal = 0;
                  if (entry && entry.sites) {
                    const foundSite = entry.sites.find(s => isDomainMatch(s.domain, site.domain));
                    if (foundSite) {
                      timeVal = foundSite.time;
                    }
                  }
                  
                  // Add today's live time if we're evaluating today
                  if (targetDate === todayStrFormatted) {
                    timeVal += site.timeSpentToday;
                  }
                  
                  return { day: dayName, time: timeVal, domainIcon: site.icon };
                });

                const dailyAvg = Math.round((weeklyData || []).reduce((acc, d) => acc + d.time, 0) / 7);
                const weeklyTotal = Math.round((weeklyData || []).reduce((acc, d) => acc + d.time, 0));
                const monthlyTotal = weeklyTotal * 4.3;

                return (
                  <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
                    <div className="flex items-center gap-4">
                      <div className="w-16 h-16 rounded-2xl bg-slate-200 dark:bg-zinc-800 flex items-center justify-center p-3">
                        <SiteIcon domain={site.domain} icon={site.cachedIcon || site.icon} size={32} />
                      </div>
                      <div>
                        <h3 className="text-2xl font-black text-slate-800 dark:text-white">{site.domain === '__short-videos__' ? 'Short Videos' : site.domain}</h3>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="px-2 py-0.5 bg-slate-200 dark:bg-zinc-800 text-[10px] font-bold rounded-full text-slate-500 uppercase tracking-wider">
                            {site.domain === '__short-videos__' ? 'Distraction' : site.category}
                          </span>
                          {getSiteBlockingMethods(site).length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {getSiteBlockingMethods(site).map(method => (
                                <span key={method} className={cn(
                                  "px-2 py-0.5 text-[9px] font-bold rounded-full uppercase tracking-wider flex items-center gap-1 shadow-sm border",
                                  method === 'Permanent' || method === 'Manual' ? "bg-rose-100 dark:bg-rose-500/10 text-rose-500 border-rose-200 dark:border-rose-500/20" :
                                  method === 'Daily' || method === 'RuleDaily' ? "bg-emerald-100 dark:bg-emerald-500/10 text-emerald-500 border-emerald-200 dark:border-emerald-500/20" :
                                  method === 'Scheduled' ? "bg-amber-100 dark:bg-amber-500/10 text-amber-500 border-amber-200 dark:border-amber-500/20" :
                                  method === 'Session' ? "bg-blue-100 dark:bg-blue-500/10 text-blue-500 border-blue-200 dark:border-blue-500/20" :
                                  "bg-slate-200 dark:bg-zinc-800 text-slate-500 border-slate-300 dark:border-zinc-700"
                                )}>
                                  {method === 'Permanent' || method === 'Manual' ? <Shield size={8} /> :
                                   method === 'Daily' || method === 'RuleDaily' ? <Hourglass size={8} /> :
                                   method === 'Scheduled' ? <Clock size={8} /> :
                                   method === 'Session' ? <Zap size={8} /> :
                                   <Activity size={8} />}
                                  {method}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <Card className={cn(
                        "p-4 border shadow-sm",
                        site.domain === '__short-videos__'
                          ? "bg-rose-50/50 dark:bg-rose-500/5 border-rose-100 dark:border-rose-500/20"
                          : "bg-emerald-50/50 dark:bg-emerald-500/5 border-emerald-100 dark:border-emerald-500/20"
                      )}>
                        <div className={cn(
                          "text-[10px] font-bold uppercase tracking-widest mb-1",
                          site.domain === '__short-videos__'
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-emerald-600 dark:text-emerald-400"
                        )}>{t("todayLabel")}</div>
                        <div className={cn(
                          "text-2xl font-black",
                          site.domain === '__short-videos__'
                            ? "text-rose-700 dark:text-rose-300"
                            : "text-emerald-700 dark:text-emerald-300"
                        )}>{formatTime(site.timeSpentToday)}</div>
                        {site.domain === '__short-videos__' && site.shortVideosCount !== undefined && (
                          <div className="text-xs text-rose-600 dark:text-rose-400 font-semibold mt-1">
                            {site.shortVideosCount} {site.shortVideosCount === 1 ? 'video' : 'videos'} watched
                          </div>
                        )}
                      </Card>
                      <Card className="p-4">
                        <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-1">{t("dailyAvg")}</div>
                        <div className="text-2xl font-black">{formatTime(dailyAvg)}</div>
                      </Card>
                      <Card className="p-4">
                        <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-1">{t("weeklyTotal")}</div>
                        <div className="text-2xl font-black">{formatTime(weeklyTotal)}</div>
                      </Card>
                      <Card className="p-4">
                        <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-1">{t("monthlyEst")}</div>
                        <div className="text-2xl font-black">{formatTime(monthlyTotal)}</div>
                      </Card>
                    </div>

                    {site.domain === '__short-videos__' && (
                      <div className="space-y-4">
                        <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider px-1">Short Videos Patterns</h4>
                        <Card className="p-4 space-y-3">
                          <p className="text-xs text-slate-500 leading-relaxed">
                            Customise the URLs tracked by this tile. Enter one URL pattern per line. Wildcards <code className="bg-slate-200 dark:bg-zinc-800 px-1 py-0.5 rounded font-mono text-[11px] text-slate-600 dark:text-zinc-300">*</code> and <code className="bg-slate-200 dark:bg-zinc-800 px-1 py-0.5 rounded font-mono text-[11px] text-slate-600 dark:text-zinc-300">${'{id}'}</code> placeholders are supported. (Case-insensitive)
                          </p>
                          <textarea
                            value={patternsText}
                            onChange={(e) => {
                              setPatternsText(e.target.value);
                              setPatternsSaveSuccess(false);
                            }}
                            rows={8}
                            placeholder="e.g. https://www.instagram.com/reel/${id}"
                            className="w-full p-2.5 font-mono text-xs border border-slate-300 dark:border-zinc-800 rounded-lg bg-white shadow-sm dark:shadow-none dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500 custom-scrollbar resize-y text-slate-800 dark:text-zinc-100"
                          />
                          <div className="flex gap-2 justify-end">
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-xs h-8"
                              onClick={() => {
                                setPatternsText(DEFAULT_SHORT_VIDEO_PATTERNS.join('\n'));
                                setPatternsSaveSuccess(false);
                              }}
                            >
                              Reset to Defaults
                            </Button>
                            <Button
                              size="sm"
                              className="text-xs h-8 bg-rose-600 hover:bg-rose-700 text-white border-none"
                              onClick={async () => {
                                const splitPatterns = patternsText
                                  .split('\n')
                                  .map(p => p.trim())
                                  .filter(p => p.length > 0);
                                
                                // Save to site record
                                site.shortVideoPatterns = splitPatterns;
                                await dbService.saveSite(site);
                                if (typeof chrome !== 'undefined' && chrome.storage) {
                                  await chrome.storage.local.set({ shortVideoPatterns: splitPatterns });
                                }
                                
                                // Update local state of sites to reflect this change immediately
                                setSites(prev => prev.map(s => s.id === site.id ? { ...s, shortVideoPatterns: splitPatterns } : s));
                                setPatternsSaveSuccess(true);
                                setTimeout(() => setPatternsSaveSuccess(false), 3000);
                              }}
                            >
                              {patternsSaveSuccess ? 'Saved ✓' : 'Save Patterns'}
                            </Button>
                          </div>
                          {patternsSaveSuccess && (
                            <div className="text-[11px] text-center text-emerald-600 dark:text-emerald-400 font-semibold mt-1">
                              Patterns successfully saved and applied to active tracking!
                            </div>
                          )}
                        </Card>
                      </div>
                    )}

                    <div className="space-y-4">
                      <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider px-1">{t("siteControls")}</h4>
                      <Card className="divide-y divide-zinc-50 dark:divide-zinc-800 p-0 overflow-hidden">
                        <div className="p-4 flex items-center justify-between">
                          <div>
                            <div className="font-bold text-sm">{t("blockSite")}</div>
                            <div className="text-xs text-slate-500">{t("blockSiteDesc")}</div>
                          </div>
                          <button 
                            onClick={() => {
                              const quickBlocksRule = rules.find((r: UsageRule) => r.id === 'quick-blocks');
                              if (quickBlocksRule) {
                                const isBlocked = quickBlocksRule.websites.includes(site.domain);
                                const newWebsites = isBlocked ? quickBlocksRule.websites.filter((w: string) => w !== site.domain) : [...quickBlocksRule.websites, site.domain];
                                const updatedRule = { ...quickBlocksRule, websites: newWebsites };
                                setRules((prev: UsageRule[]) => prev.map((r: UsageRule) => r.id === 'quick-blocks' ? updatedRule : r));
                                dbService.saveRule(updatedRule);
                              }
                            }}
                            className={cn(
                              "w-10 h-5 rounded-full transition-all relative",
                              rules.find(r => r.id === 'quick-blocks')?.websites.includes(site.domain) ? "bg-rose-500" : "bg-zinc-200"
                            )}
                          >
                            <div className={cn(
                              "absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-all",
                              rules.find(r => r.id === 'quick-blocks')?.websites.includes(site.domain) ? "left-5.5" : "left-0.5"
                            )} />
                          </button>
                        </div>
                        <div className="p-4 flex items-center justify-between">
                          <div>
                            <div className="font-bold text-sm">{t("dailyLimit")}</div>
                            <div className="text-xs text-slate-500">{t("dailyLimitDesc")}</div>
                          </div>
                          <button 
                            onClick={() => {
                              const quickLimitsRule = rules.find((r: UsageRule) => r.id === 'quick-limits');
                              if (quickLimitsRule) {
                                const isLimited = quickLimitsRule.websites.includes(site.domain);
                                const newWebsites = isLimited ? quickLimitsRule.websites.filter((w: string) => w !== site.domain) : [...quickLimitsRule.websites, site.domain];
                                const updatedRule = { ...quickLimitsRule, websites: newWebsites };
                                setRules((prev: UsageRule[]) => prev.map((r: UsageRule) => r.id === 'quick-limits' ? updatedRule : r));
                                dbService.saveRule(updatedRule);
                              }
                            }}
                            className={cn(
                              "w-10 h-5 rounded-full transition-all relative",
                              rules.find(r => r.id === 'quick-limits')?.websites.includes(site.domain) ? "bg-amber-500" : "bg-zinc-200"
                            )}
                          >
                            <div className={cn(
                              "absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-all",
                              rules.find(r => r.id === 'quick-limits')?.websites.includes(site.domain) ? "left-5.5" : "left-0.5"
                            )} />
                          </button>
                        </div>
                      </Card>
                    </div>

                    <Button 
                      variant="outline" 
                      className={`w-full relative ${
                        !isPremium
                          ? 'border border-amber-400 dark:border-amber-500 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-amber-950 dark:text-amber-200'
                          : 'text-rose-500 border-rose-100 hover:bg-rose-50 dark:border-rose-500/20 dark:hover:bg-rose-500/5'
                      }`}
                      onClick={async () => {
                        if (!isPremium) {
                          setSelectedSiteId(null);
                          navigate('/premium');
                          return;
                        }
                        // UI-005: Stop Tracking actually deletes the site from tracking
                        const siteId = site.id;
                        setSites(prev => prev.filter(s => s.id !== siteId));
                        setSelectedSiteId(null);
                        await dbService.deleteSite(siteId);
                      }}
                    >
                      <Trash2 size={18} /> {t("stopTrackingDomain")}
                      {!isPremium && (
                        <span className="absolute -top-2 -right-2 text-[16px] leading-none select-none">✨</span>
                      )}
                    </Button>
                  </div>
                );
              })()}
            </motion.div>
          )}
        </AnimatePresence>
      </div>



      <style dangerouslySetInnerHTML={{ __html: `
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #e2e8f0;
          border-radius: 10px;
        }
        .dark .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #1f2937;
        }
      `}} />
    </div>
    </AppContext.Provider>
  );
}

function NavButton({ 
  active, 
  onClick, 
  icon, 
  label 
}: { 
  active: boolean; 
  onClick: () => void; 
  icon: React.ReactNode; 
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <button 
      onClick={onClick}
      className={cn(
        "flex flex-col items-center gap-1 transition-all",
        active ? "text-emerald-500 scale-110" : "text-zinc-400 hover:text-slate-600 dark:hover:text-zinc-200"
      )}
    >
      <div className={cn(
        "p-1 rounded-lg transition-all",
        active && "bg-emerald-50 dark:bg-emerald-500/10"
      )}>
        {icon}
      </div>
      <span className="text-[10px] font-bold uppercase tracking-tighter">{label === "Usage Stats" ? t("usageStats") : label === "Usage Limits" ? t("usageLimits") : label === "Deep Work" ? t("deepWork") : label}</span>
    </button>
  );
}
