import { dbService } from './services/db';
import { TrackedSite, TimelineSegment } from './types';
import { submitAnonymousDailyUsage, auth, db, FIREBASE_ENABLED } from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { DOMAINS, ALARMS, STORAGE_KEYS, SESSION_STORAGE_KEYS, ADULT_DOMAINS, FEATURE_FLAGS, isProductionExtension } from './constants';
import { isDomainMatch, getDomainFromUrl, isScheduleActiveNow, DEFAULT_SHORT_VIDEO_PATTERNS, matchUrlAgainstPattern, normalizeRedirectUrl } from './lib/utils';
import { isCommonlyDistractingSite } from './lib/distractingSites';
import { isTargetHostUnlocked } from './lib/password';
import { isUrlMatch } from './lib/matcher';
import { generatePremiumSignature, generateSyncChecksum } from './lib/premiumSecurity';
import { speak, speechMessages } from './lib/speech';
import {
  GUARDIAN_RECHECK_PREFIX,
  applyGuardianOverrideInBackground,
  completeGuardianSessionToPending,
  deactivateGuardianSessionState,
  dismissGuardianPromptForSession,
  dismissPendingCompletionInBackground,
  ensureContentScriptForActiveTabs,
  ensureContentScriptInjected,
  evaluateTabForGuardian,
  extendGuardianSessionInBackground,
  finishCompletedSessionInBackground,
  getGuardianStorageState,
  grantGuardianBreakInBackground,
  handleActiveFocusChangeForGuardian,
  handleOpenGuardianAppeal,
  handleTabClosedForGuardian,
  handleTabNavigatedForGuardian,
  injectOverlayBundles,
  openGoalPromptOnTab,
  openGuardianSidePanel,
  recheckTabForGuardian,
  resolveEffectiveSession,
  restoreGuardianStateOnStartup,
  sendOverlayMessage,
  sendTabMessageSafe,
  startGuardianSessionInBackground,
  syncGuardianFromFocusSessionChange,
  updateGuardianGoalInBackground,
} from './background/focusGuardian';
import {
  confirmGuardianActionInBackground,
  startGuardianChatTurnInBackground,
  stopGuardianChatTurnInBackground,
} from './background/guardianChatRunner';
import { guardianAIService } from './ai/guardian';
import {
  isEligibleWebUrl,
  prewarmFocusDecisionModel,
  prewarmGoalValidationModel,
  validateFocusGoal,
} from './ai/focusDecision';
import {
  hydrateRemoteModelConfigFromStorage,
  normalizeCloudModel,
  normalizeInferencePreference,
  subscribeToRemoteModelStorageChanges,
} from './ai/config';
import { aiService } from './ai';
import type { GuardianGoalSession, Settings } from './types';

subscribeToRemoteModelStorageChanges();
void hydrateRemoteModelConfigFromStorage();

const ASK_EVERYTIME_CLOSE_PREFIX = 'ask-everytime-close::';

interface AskEveryTimeTabRecord {
  domain: string;
  expiresAt: number | null;
  unlimited: boolean;
}

let fallbackAskEveryTimeTabs: Record<string, AskEveryTimeTabRecord> = {};

async function getAskEveryTimeTabsMap(): Promise<Record<string, AskEveryTimeTabRecord>> {
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
    try {
      const res = await chrome.storage.session.get([SESSION_STORAGE_KEYS.ASK_EVERYTIME_TABS]);
      const stored = res?.[SESSION_STORAGE_KEYS.ASK_EVERYTIME_TABS];
      if (stored && typeof stored === 'object') {
        fallbackAskEveryTimeTabs = stored as Record<string, AskEveryTimeTabRecord>;
        return fallbackAskEveryTimeTabs;
      }
    } catch {
      // Ignore session storage errors
    }
  }
  return fallbackAskEveryTimeTabs;
}

async function saveAskEveryTimeTabsMap(map: Record<string, AskEveryTimeTabRecord>): Promise<void> {
  fallbackAskEveryTimeTabs = map;
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
    try {
      await chrome.storage.session.set({
        [SESSION_STORAGE_KEYS.ASK_EVERYTIME_TABS]: map,
      });
    } catch {
      // Ignore session storage errors
    }
  }
}

async function clearAskEveryTimeForTab(tabId: number): Promise<void> {
  const key = String(tabId);
  const map = await getAskEveryTimeTabsMap();
  if (map[key]) {
    const next = { ...map };
    delete next[key];
    await saveAskEveryTimeTabsMap(next);
  }
  if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
    await chrome.alarms.clear(`${ASK_EVERYTIME_CLOSE_PREFIX}${tabId}`).catch(() => {});
  }
}

async function isActiveFocusSessionRunning(): Promise<boolean> {
  try {
    const guardianState = await getGuardianStorageState();
    const { activeSession } = resolveEffectiveSession(
      guardianState.session,
      guardianState.focusSession,
      guardianState.settings,
      Date.now()
    );
    return Boolean(activeSession);
  } catch {
    return false;
  }
}

async function isDomainBlockedByActiveRulesOrFocus(domain: string, url: string, tabId?: number): Promise<boolean> {
  try {
    const [storageRes, rules, sites] = await Promise.all([
      chrome.storage.local.get([
        STORAGE_KEYS.BLOCKED_BY_OVERLAY,
        STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED,
        STORAGE_KEYS.FOCUS_ALLOWED_SITES,
        STORAGE_KEYS.FOCUS_SESSION,
        STORAGE_KEYS.GUARDIAN_SESSION,
        STORAGE_KEYS.TEMPORARY_UNBLOCKS,
        'isFocusModeActive',
        'tabUnlockedHosts',
      ]),
      getCachedRules(),
      getCachedSites(),
    ]);

    const isFocusActive = Boolean(
      storageRes.isFocusModeActive ||
        (storageRes[STORAGE_KEYS.FOCUS_SESSION] as any)?.isActive ||
        (storageRes[STORAGE_KEYS.GUARDIAN_SESSION] as any)?.isActive
    );
    const isStrictFocus = Boolean(storageRes[STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED]);
    const allowedSites = (storageRes[STORAGE_KEYS.FOCUS_ALLOWED_SITES] as string[]) || [];
    if (isFocusActive && isStrictFocus && !allowedSites.some((s) => isDomainMatch(s, domain))) {
      return true;
    }

    if (tabId !== undefined) {
      const tabUnlockedHosts = (storageRes.tabUnlockedHosts as Record<string, string[]>) || {};
      const hosts = tabUnlockedHosts[tabId] || [];
      if (hosts.some((h) => isTargetHostUnlocked(h, domain))) {
        return false;
      }
    }

    const blockedByOverlay = (storageRes[STORAGE_KEYS.BLOCKED_BY_OVERLAY] as string[]) || [];
    if (blockedByOverlay.some((d) => isDomainMatch(d, domain))) {
      return true;
    }

    const activeRulesForDomain = (rules || []).filter(
      (r: any) => r.isEnabled && Array.isArray(r.websites) && r.websites.some((w: string) => isDomainMatch(w, domain))
    );
    if (activeRulesForDomain.some((r: any) => r.methods?.blockNow || r.methods?.challengeGate || r.methods?.manualSessionTimer)) {
      const isUrlExcepted = activeRulesForDomain.some((r: any) =>
        r.exceptions &&
        Object.keys(r.exceptions).some((domainKey) =>
          isDomainMatch(domainKey, domain) &&
          r.exceptions[domainKey].some((e: string) => {
            const match = e.match(/^(.*?)\s*\((.*?)\)$/);
            return isUrlMatch(match ? match[1].trim() : e, url);
          })
        )
      );
      if (!isUrlExcepted) return true;
    }

    const matchingSite = (sites || []).find((s: any) => isDomainMatch(s.domain, domain));
    if (matchingSite?.isPermanentlyBlocked) {
      return true;
    }
  } catch {
    // Ignore evaluation errors
  }
  return false;
}

// Listen for notification button clicks
if (typeof chrome !== 'undefined' && chrome.notifications) {
  chrome.notifications.onButtonClicked.addListener(async (notificationId, buttonIndex) => {
    if (notificationId === 'focus-extend') {
      const result = await chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION]);
      const focusSession = result[STORAGE_KEYS.FOCUS_SESSION] as any;
      if (focusSession && focusSession.isActive && !focusSession.isBreak) {
        if (buttonIndex === 0) {
          // Extend 10 min
          const additionalTime = 10 * 60;
          const updatedSession = {
            ...focusSession,
            duration: focusSession.duration + additionalTime,
            remainingTime: focusSession.remainingTime + additionalTime,
            endTime: (focusSession.endTime || Date.now()) + (additionalTime * 1000)
          };
          chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_SESSION]: updatedSession });
          chrome.notifications.clear(notificationId);
          speak(speechMessages.focusExtended(10));
        } else if (buttonIndex === 1) {
          // Take a break (end now)
          const updatedSession = {
            ...focusSession,
            endTime: Date.now()
          };
          chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_SESSION]: updatedSession });
          chrome.notifications.clear(notificationId);
        }
      }
    }
  });
}

// --- Auth State ---
let currentUser: User | null = null;
if (FIREBASE_ENABLED) {
  onAuthStateChanged(auth, (user) => {
    currentUser = user;
  });
}

let isFocusModeOn = false;
let currentFocusSession: any = null;

// --- Rating Webstore Tab Timer State ---
let ratingTimerStart: number | null = null;
let ratingTimerId: any = null;
let activeTrackingUrl: string | null = null;
let isRatingAlertClosed: boolean = false;

function checkIsWebstoreUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return url.includes('ghgchnonkmhcpadhogbbbomeegialbgp') ||
    url.includes('chromewebstore.google.com') ||
    url.includes('tally.so');
}

async function handleWebstoreTabFocus(url: string | null | undefined) {
  if (!FEATURE_FLAGS.ENABLE_RATING_TILE) return;
  const isWebstore = checkIsWebstoreUrl(url);

  if (isWebstore && isRatingAlertClosed) {
    if (!ratingTimerStart) {
      ratingTimerStart = Date.now();
      activeTrackingUrl = url || '';

      if (ratingTimerId) {
        clearTimeout(ratingTimerId);
      }

      ratingTimerId = setTimeout(async () => {
        if (ratingTimerStart) {
          const elapsed = (Date.now() - ratingTimerStart) / 1000;
          if (elapsed >= 11.5) {
            if (typeof chrome !== 'undefined' && chrome.storage) {
              const res = await chrome.storage.local.get(['isPremium']);
              const isPrem = res.isPremium === true;

              await chrome.storage.local.set({
                hasRated: true,
                ...(isPrem ? { hasRatedPremium: true } : {})
              });
            }
          }
        }
      }, 12000);
    }
  } else {
    if (ratingTimerId) {
      clearTimeout(ratingTimerId);
      ratingTimerId = null;
    }
    ratingTimerStart = null;
    activeTrackingUrl = null;
  }
}

const processedPaymentUrls = new Set<string>();

async function handlePaymentRedirection(urlStr: string, tabId?: number) {
  if (!FEATURE_FLAGS.ENABLE_PREMIUM) return;
  try {
    if (!urlStr) return;
    if (processedPaymentUrls.has(urlStr)) {
      return;
    }

    const url = new URL(urlStr);
    if (!url.origin.includes('focus-shield.pages.dev') && !url.origin.includes('localhost') && !url.origin.includes('127.0.0.1')) {
      return;
    }

    const status = url.searchParams.get('status');
    const checkoutId = url.searchParams.get('checkout_id') || url.searchParams.get('checkoutId');
    const subscriptionId = url.searchParams.get('subscription_id') || url.searchParams.get('subscriptionId');
    const paramUserId = url.searchParams.get('userId') || url.searchParams.get('user_id');

    const hasPaymentParams = status || checkoutId || subscriptionId;

    if (hasPaymentParams && paramUserId) {
      processedPaymentUrls.add(urlStr);
      console.log('[handlePaymentRedirection] Initiating secure backend payment verification for user:', paramUserId, 'checkoutId:', checkoutId, 'subscriptionId:', subscriptionId);

      const WORKER_URL = 'https://dodo-worker.vortexim.workers.dev';
      const isProduction = isProductionExtension();
      const verifyRes = await fetch(`${WORKER_URL}/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userId: paramUserId,
          checkoutId: checkoutId || null,
          subscriptionId: subscriptionId || null,
          isProduction
        }),
      });

      if (verifyRes.ok) {
        const verifyData = await verifyRes.json() as any;
        if (verifyData.success) {
          console.log('[handlePaymentRedirection] Payment verified successfully on Dodo, upgrading locally with cryptographic signature...');
          if (chrome.storage) {
            const duration = 7 * 24 * 60 * 60 * 1000;
            const newExpiresAt = Date.now() + duration;
            const newSignature = await generatePremiumSignature(true, newExpiresAt, paramUserId);
            const newChecksum = generateSyncChecksum(true, newExpiresAt, paramUserId);

            await chrome.storage.local.set({
              isPremium: true,
              premiumExpiresAt: newExpiresAt,
              premiumUserId: paramUserId,
              premiumSignature: newSignature,
              premiumChecksum: newChecksum,
              premiumLastVerifiedAt: Date.now()
            });
          }
        } else {
          console.warn('[handlePaymentRedirection] Payment token could not be verified by worker:', verifyData.reason);
        }
      } else {
        console.error('[handlePaymentRedirection] Worker response error:', verifyRes.status);
      }

      // Close the tab once verification processing completes
      if (tabId && typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.remove) {
        try {
          await chrome.tabs.remove(tabId);
          console.log('[handlePaymentRedirection] Successfully closed success/failure payment tab:', tabId);
        } catch (tabErr) {
          console.error('[handlePaymentRedirection] Failed to close tab:', tabErr);
        }
      }
    }
  } catch (err: any) {
    console.error('[handlePaymentRedirection] Error handling payment callback:', err.message);
  }
}

if (typeof chrome !== 'undefined' && chrome.storage) {
  chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION]).then(res => {
    currentFocusSession = res[STORAGE_KEYS.FOCUS_SESSION] || null;
  }).catch(() => { });
}

// --- Cache Layer ---
let cachedRules: any[] | null = null;
let cachedSites: any[] | null = null;
let cachedSettings: any | null = null;

async function getCachedRules() {
  if (!cachedRules) cachedRules = await dbService.getRules();
  return cachedRules;
}
async function getCachedSites() {
  if (!cachedSites) cachedSites = await dbService.getSites();
  return cachedSites;
}
async function getCachedSettings() {
  if (!cachedSettings) cachedSettings = await dbService.getSettings();
  return cachedSettings;
}

if (typeof chrome !== 'undefined' && chrome.storage) {
  chrome.storage.onChanged.addListener((changes) => {
    if (changes[STORAGE_KEYS.SETTINGS]) {
      const oldSettings = changes[STORAGE_KEYS.SETTINGS].oldValue as Partial<Settings> | undefined;
      const nextSettings = (changes[STORAGE_KEYS.SETTINGS].newValue as Settings | undefined) || null;
      const prevMode = normalizeInferencePreference(oldSettings?.aiInferenceMode);
      cachedSettings = nextSettings;
      const nextMode = normalizeInferencePreference(nextSettings?.aiInferenceMode);
      if (prevMode !== nextMode) {
        aiService.clearOnDeviceCooldowns();
      }
    }
    if (changes.isFocusModeOn) {
      isFocusModeOn = changes.isFocusModeOn.newValue as boolean;
    }
    if (changes[STORAGE_KEYS.FOCUS_SESSION]) {
      currentFocusSession = changes[STORAGE_KEYS.FOCUS_SESSION].newValue || null;
      if (activeDomain && activeTabId) {
        updateBadgeForTab(activeDomain, activeTabId).catch(() => { });
      }
    }
  });

  // Listen for db updates (from Side Panel)
  dbService.onUpdate(() => {
    cachedRules = null;
    cachedSites = null;
    cachedSettings = null;
    debouncedUpdateBlockingRules();
  });
}

// --- Optimization State ---
let lastBlockedDomainsHash: string = "";

// --- Session Tracking ---
let sessionStarts: { [domain: string]: number } = {}; // domain -> timestamp
let cooldowns: { [domain: string]: number } = {}; // domain -> timestamp (end of cooldown)
let temporaryUnblocks: { [domain: string]: number } = {}; // domain -> timestamp (expiry)
let blockEvents: { [domain: string]: number } = {}; // domain -> count
let lastGentleNudgeNotificationTimes: { [domain: string]: number } = {};

// --- Initialization ---
let setupPromise: Promise<void> | null = null;
let hasPrewarmedThisBoot = false;

async function prewarmOnDeviceRolesInBackground(force = false): Promise<void> {
  if (hasPrewarmedThisBoot && !force) return;
  hasPrewarmedThisBoot = true;
  try {
    let rawMode = cachedSettings?.aiInferenceMode;
    let isSessionActive = isFocusModeOn;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const res = await chrome.storage.local
        .get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.GUARDIAN_SESSION, STORAGE_KEYS.FOCUS_SESSION])
        .catch(() => null);
      if (!rawMode) {
        rawMode = (res?.[STORAGE_KEYS.SETTINGS] as Settings | undefined)?.aiInferenceMode;
      }
      const gs = res?.[STORAGE_KEYS.GUARDIAN_SESSION] as any;
      const fs = res?.[STORAGE_KEYS.FOCUS_SESSION] as any;
      isSessionActive = Boolean(
        isSessionActive ||
          (gs?.isActive && gs.endsAt > Date.now()) ||
          (fs?.isActive && !fs.isBreak)
      );
    }
    const mode = normalizeInferencePreference(rawMode);
    if (mode !== 'prefer_on_device' && mode !== 'only_on_device') return;
    // Only prewarm AI1 on boot/audio when a focus session is actually active;
    // Guardian AI warms on demand when the Side Panel opens or an appeal starts.
    if (isSessionActive || force) {
      await prewarmFocusDecisionModel(mode, { includeGoalValidation: false });
    }
  } catch {
    // Ignore warmup errors in constrained contexts
  }
}

async function initializeExtension() {
  if (setupPromise) return setupPromise;

  setupPromise = (async () => {
    if (typeof chrome === 'undefined' || !chrome.storage) return;

    const currentVersion = chrome.runtime?.getManifest?.()?.version;
    if (currentVersion) {
      chrome.storage.local.set({ extensionVersion: currentVersion });
    }

    const result = await chrome.storage.local.get([
      STORAGE_KEYS.SESSION_STARTS,
      STORAGE_KEYS.COOLDOWNS,
      STORAGE_KEYS.BLOCK_EVENTS,
      STORAGE_KEYS.IS_FOCUS_MODE_ON,
      STORAGE_KEYS.TEMPORARY_UNBLOCKS,
      STORAGE_KEYS.PENDING_USAGE,
      STORAGE_KEYS.ACTIVE_DOMAIN,
      STORAGE_KEYS.LAST_TRACKING_TIMESTAMP,
      STORAGE_KEYS.LAST_HISTORY_SAVE_DAY
    ]);

    sessionStarts = (result[STORAGE_KEYS.SESSION_STARTS] as { [domain: string]: number }) || {};
    cooldowns = (result[STORAGE_KEYS.COOLDOWNS] as { [domain: string]: number }) || {};
    blockEvents = (result[STORAGE_KEYS.BLOCK_EVENTS] as { [domain: string]: number }) || {};
    temporaryUnblocks = (result[STORAGE_KEYS.TEMPORARY_UNBLOCKS] as { [domain: string]: number }) || {};
    isFocusModeOn = (result[STORAGE_KEYS.IS_FOCUS_MODE_ON] as boolean) || false;
    pendingUsage = (result[STORAGE_KEYS.PENDING_USAGE] as { [domain: string]: number }) || {};
    activeDomain = result[STORAGE_KEYS.ACTIVE_DOMAIN] as string | null;
    lastTrackingTimestamp = (result[STORAGE_KEYS.LAST_TRACKING_TIMESTAMP] as number) || Date.now();

    const storedDate = result[STORAGE_KEYS.LAST_HISTORY_SAVE_DAY];
    if (!storedDate || typeof storedDate !== 'string') {
      lastHistorySaveDate = getLocalYYYYMMDD(new Date());
      if (chrome.storage) {
        chrome.storage.local.set({ [STORAGE_KEYS.LAST_HISTORY_SAVE_DAY]: lastHistorySaveDate });
      }
    } else {
      lastHistorySaveDate = storedDate;
    }

    await checkDayChange();
    await updateBlockingRules();

    try {
      const initialSettings = await dbService.getSettings();
      cachedSettings = initialSettings;
      await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: initialSettings });
    } catch {
      // Ignore settings sync errors on startup
    }

    // Load liveUsageMap with the database values
    await loadLiveUsageMap();

    // Track accumulated time on the previously saved domain before potentially changing activeDomain
    // Pass true to skipInitWait to prevent deadlock
    await trackUsage(undefined, true);
    await getInitialTab();
    await registerOpenTabs();

    if (activeDomain && isWindowFocused) {
      startBadgeTicker();
    }

    // Recover audio state on wake
    if (typeof syncAudioState !== 'undefined') {
      syncAudioState();
    }

    // Restore any active or recently finished focus session across browser restarts
    await restoreGuardianStateOnStartup(false);

    // Quietly pre-warm on-device Nano role sessions when already downloaded & enabled
    void prewarmOnDeviceRolesInBackground();
  })();

  return setupPromise;
}

async function registerOpenTabs() {
  if (typeof chrome === 'undefined' || !chrome.tabs) return;
  try {
    const tabs = await chrome.tabs.query({});
    const sites = await dbService.getSites();
    const existingDomains = new Map(sites.map(s => [s.domain, s]));

    for (const tab of tabs) {
      if (tab.incognito) continue;
      if (tab.url) {
        const domain = getDomainFromUrl(tab.url);
        if (domain && domain !== DOMAINS.BROWSER_PAGES) {
          const existingSite = existingDomains.get(domain);
          if (!existingSite) {
            const newSite: TrackedSite = {
              id: Math.random().toString(36).substr(2, 9),
              domain: domain,
              icon: tab.favIconUrl || `https://www.google.com/s2/favicons?domain=${domain}&sz=64`,
              timeSpentToday: 0, // Initialize with 0s
              dailyLimit: null,
              isPermanentlyBlocked: false,
              blockDuringFocusMode: true,
              hourlyUsage: {},
              lastVisited: Date.now()
            };
            await dbService.saveSite(newSite);
            existingDomains.set(domain, newSite);
          }
        }
      }
    }
  } catch (e) {
    console.warn("Failed to register open tabs", e);
  }
}

async function checkDayChange() {
  const todayStr = getLocalYYYYMMDD(new Date());
  if (todayStr !== lastHistorySaveDate) {
    const oldHistorySaveDate = lastHistorySaveDate;
    lastHistorySaveDate = todayStr;
    if (chrome.storage) {
      chrome.storage.local.set({ [STORAGE_KEYS.LAST_HISTORY_SAVE_DAY]: todayStr });
    }
    try {
      // If today is different from last save date, save the current accumulation
      await saveDailyHistory(oldHistorySaveDate);
      await cleanupSitesStore();
      await pruneMetadata();
    } catch (e) {
      console.error("Day rollover save failed:", e);
    }
  }
}

let extensionInitPromise: Promise<void>;

// Run initialization
extensionInitPromise = initializeExtension();

// --- Context Menus ---
if (typeof chrome !== 'undefined' && chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({
      id: 'focus-root',
      title: chrome.i18n.getMessage('bgFocusControl') || 'Focus Control',
      contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio']
    });

    chrome.contextMenus.create({
      id: 'block-domain',
      parentId: 'focus-root',
      title: chrome.i18n.getMessage('bgBlockDomain') || 'Block this Domain',
      contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio']
    });

    chrome.contextMenus.create({
      id: 'limit-domain',
      parentId: 'focus-root',
      title: chrome.i18n.getMessage('bgSetQuickLimit') || 'Add to Daily Limits Rule',
      contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio']
    });

    chrome.contextMenus.create({
      id: 'open-dashboard',
      parentId: 'focus-root',
      title: chrome.i18n.getMessage('bgOpenDashboard') || 'Open Focus Dashboard',
      contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio']
    });


    chrome.contextMenus.create({
      id: 'rate-us',
      title: `✨ ${chrome.i18n.getMessage('bgRateUs') || 'Rate Us'}`,
      contexts: ['action']
    });

    chrome.contextMenus.create({
      id: 'feedback',
      title: `💬 ${chrome.i18n.getMessage('bgFeedback') || 'Feedback'}`,
      contexts: ['action']
    });

    chrome.contextMenus.create({
      id: 'report-bug',
      title: `🐞 ${chrome.i18n.getMessage('bgReportBug') || 'Report a Bug'}`,
      contexts: ['action']
    });

    chrome.contextMenus.create({
      id: 'language-root',
      title: `🌐 ${chrome.i18n.getMessage('appLanguage') || 'Language'}`,
      contexts: ['action']
    });

    chrome.storage.local.get('app_language', (res) => {
      const currentLang = res.app_language || 'en';
      const langs = [
        { code: 'en', label: 'English' },
        { code: 'es', label: 'Español' },
        { code: 'de', label: 'Deutsch' },
        { code: 'fr', label: 'Français' },
        { code: 'pt', label: 'Português' },
        { code: 'it', label: 'Italiano' },
        { code: 'nl', label: 'Nederlands' },
        { code: 'pl', label: 'Polski' },
        { code: 'tr', label: 'Türkçe' },
        { code: 'hi', label: 'हिन्दी' },
        { code: 'ja', label: '日本語' },
        { code: 'ko', label: '한국어' }
      ];

      langs.forEach(lang => {
        chrome.contextMenus.create({
          id: `lang-${lang.code}`,
          parentId: 'language-root',
          type: 'radio',
          checked: lang.code === currentLang,
          title: lang.label,
          contexts: ['action']
        });
      });
    });

  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.app_language) {
      const newLang = changes.app_language.newValue;
      try {
        chrome.contextMenus.update(`lang-${newLang}`, { checked: true });
      } catch (e) { }
    }
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith('lang-')) {
      const lang = info.menuItemId.replace('lang-', '');
      await chrome.storage.local.set({ app_language: lang });
      return;
    }
    if (info.menuItemId === 'report-bug' || info.menuItemId === 'feedback') {
      chrome.tabs.create({ url: 'https://tally.so/r/zxOa8q?utm_source=focus_extension&utm_medium=context_menu&utm_campaign=feedback' });
      return;
    }

    if (info.menuItemId === 'rate-us') {
      chrome.tabs.create({ url: 'https://chromewebstore.google.com/detail/focus/ghgchnonkmhcpadhogbbbomeegialbgp/reviews?utm_source=focus_extension&utm_medium=context_menu&utm_campaign=rate_us' });
      return;
    }

    if (tab && tab.url) {
      const domain = getDomainFromUrl(tab.url);
      if (!domain || domain === DOMAINS.BROWSER_PAGES) return;

      if (info.menuItemId === 'block-domain') {
        const rules = await dbService.getRules();
        let quickBlocksRule = rules.find((r: any) => r.id === 'quick-blocks');

        if (!quickBlocksRule) {
          quickBlocksRule = {
            id: 'quick-blocks',
            name: chrome?.i18n?.getMessage('quickBlocksRule') || 'Quick Blocks',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { blockNow: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          await dbService.saveRule(quickBlocksRule);
        }

        if (!quickBlocksRule.websites.includes(domain)) {
          quickBlocksRule.websites.push(domain);
          await dbService.saveRule(quickBlocksRule);
        }

        // Keep site entry creation so stats work
        const sites = await dbService.getSites();
        let site = sites.find(s => s.domain === domain);
        if (!site) {
          const newSite: TrackedSite = {
            id: Math.random().toString(36).substr(2, 9),
            domain,
            timeSpentToday: 0,
            icon: `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
            dailyLimit: null,
            isPermanentlyBlocked: false,
            blockDuringFocusMode: true,
            hourlyUsage: {}
          };
          await dbService.saveSite(newSite);
        }

        // Notify user
        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: chrome.i18n.getMessage('bgSiteBlocked') || 'Site Blocked',
          message: (chrome.i18n.getMessage('bgSiteBlockedMsg') || '{domain} has been added to your block list.').replace('{domain}', domain)
        });

        // Refresh rules
        await updateBlockingRules();
      } else if (info.menuItemId === 'limit-domain') {
        const rules = await dbService.getRules();
        let quickLimitsRule = rules.find((r: any) => r.id === 'quick-limits');

        if (!quickLimitsRule) {
          quickLimitsRule = {
            id: 'quick-limits',
            name: chrome?.i18n?.getMessage('quickLimitsRule') || 'Daily Limits',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { manualSessionTimer: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          await dbService.saveRule(quickLimitsRule);
        }

        if (!quickLimitsRule.websites.includes(domain)) {
          quickLimitsRule.websites.push(domain);
          await dbService.saveRule(quickLimitsRule);
        }

        const sites = await dbService.getSites();
        let site = sites.find(s => s.domain === domain);

        if (!site) {
          const newSite: TrackedSite = {
            id: Math.random().toString(36).substr(2, 9),
            domain,
            timeSpentToday: 0,
            icon: `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
            dailyLimit: null,
            isPermanentlyBlocked: false,
            blockDuringFocusMode: true,
            hourlyUsage: {}
          };
          await dbService.saveSite(newSite);
        }

        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: chrome.i18n.getMessage('bgLimitSet') || 'Limit Set',
          message: `${domain} added to Daily Limits rule.`
        });

        await updateBlockingRules();
      } else if (info.menuItemId === 'open-dashboard') {
        if (chrome.sidePanel) {
          chrome.sidePanel.open({ tabId: tab.id });
        }
      }
    }
  });
}

// Handle installation
if (typeof chrome !== 'undefined' && chrome.runtime) {
  if (chrome.runtime.onConnect) {
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name === 'fg-lifecycle') {
        port.onDisconnect.addListener(() => {});
      }
    });
  }
  if (chrome.runtime.setUninstallURL) {
    chrome.runtime.setUninstallURL("https://tally.so/r/WOgo6P?utm_source=focus_extension&utm_medium=uninstall&utm_campaign=uninstall_survey");
  }
  chrome.runtime.onStartup.addListener(() => {
    void restoreGuardianStateOnStartup(true);
    void initializeExtension();
  });

  chrome.runtime.onInstalled.addListener((details) => {
    // initializeExtension will run anyway on SW start, but we call it here to be explicit
    // and ensure rules are fresh on update/install
    void initializeExtension().then(() => {
      if (details.reason === 'install' || details.reason === 'update') {
        void ensureContentScriptForActiveTabs();
      }
    });

    if (details.reason === 'install') {
      setTimeout(() => {
        chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
      }, 5000);
    }
  });
}

// --- Side Panel Setup ---
if (typeof chrome !== 'undefined' && chrome.sidePanel) {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error(error));
}

// --- Usage Tracking ---
let activeTabId: number | null = null;
let activeDomain: string | null = null;
let activeUrl: string | null = null;
let activeTabIncognito: boolean = false;

async function getInitialTab() {
  if (typeof chrome !== 'undefined' && chrome.tabs) {
    try {
      let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      }
      if (tab && tab.id && tab.url) {
        activeTabId = tab.id;
        activeUrl = tab.url;
        activeTabIncognito = Boolean(tab.incognito);
        await handleShortVideoUrlChange(tab.id, tab.url, activeTabIncognito);
        const newDomain = getDomainFromUrl(tab.url);

        // Only trigger session start if domain actually changed or wasn't tracked
        if (newDomain && newDomain !== activeDomain) {
          activeDomain = newDomain;
          sessionStarts[activeDomain] = Date.now();
          chrome.storage.local.set({
            [STORAGE_KEYS.SESSION_STARTS]: sessionStarts,
            [STORAGE_KEYS.ACTIVE_DOMAIN]: activeDomain
          });
        }
        await updateBadgeForTab(activeDomain, activeTabId);
      }
    } catch (e) {
      console.warn('Failed to get initial tab:', e);
    }
  }
}

let lastShortVideoIdByTab: { [tabId: number]: string } = {};

async function getShortVideoInfo(urlStr: string) {
  if (!urlStr) return { isShortVideo: false };
  try {
    const domain = '__short-videos__';
    const sites = await dbService.getSites();
    const site = sites.find(s => s.domain === domain);
    const patterns = site?.shortVideoPatterns && site.shortVideoPatterns.length > 0
      ? site.shortVideoPatterns
      : DEFAULT_SHORT_VIDEO_PATTERNS;

    for (const pattern of patterns) {
      const matchResult = matchUrlAgainstPattern(urlStr, pattern);
      if (matchResult.matches) {
        return { isShortVideo: true, id: matchResult.id, platform: 'custom' };
      }
    }
  } catch (e) {
    console.error('Error matching short video patterns:', e);
  }
  return { isShortVideo: false };
}

async function handleShortVideoUrlChange(tabId: number, url: string, isIncognito: boolean = false) {
  if (!url) return;
  if (isIncognito) {
    delete lastShortVideoIdByTab[tabId];
    return;
  }
  const videoInfo = await getShortVideoInfo(url);
  if (videoInfo.isShortVideo && videoInfo.id) {
    const prevId = lastShortVideoIdByTab[tabId];
    if (prevId !== videoInfo.id) {
      lastShortVideoIdByTab[tabId] = videoInfo.id;
      const domain = '__short-videos__';
      const sites = await dbService.getSites();
      let site = sites.find(s => s.domain === domain);
      if (!site) {
        const newSite: TrackedSite = {
          id: 'short-videos-special-site',
          domain: domain,
          icon: 'lucide-film',
          timeSpentToday: 0,
          dailyLimit: null,
          isPermanentlyBlocked: false,
          blockDuringFocusMode: false,
          blockingMethod: 'Standard',
          shortVideosCount: 1,
          lastVisited: Date.now(),
          shortVideoPatterns: DEFAULT_SHORT_VIDEO_PATTERNS
        };
        await dbService.saveSite(newSite);
      } else {
        const currentCount = Number(site.shortVideosCount) || 0;
        await dbService.patchSites([{
          id: site.id,
          patches: {
            shortVideosCount: currentCount + 1,
            lastVisited: Date.now()
          }
        }]);
      }
    }
  } else {
    delete lastShortVideoIdByTab[tabId];
  }
}

function getLocalYYYYMMDD(d: Date) {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

let startTime: number = Date.now(); // Local reference for event timing
let lastTrackingTimestamp: number = Date.now();
let isWindowFocused: boolean = true;
let lastHistorySaveDate: string = getLocalYYYYMMDD(new Date());
let pendingUsage: { [domain: string]: number } = {}; // domain -> seconds to add
let liveUsageMap: { [domain: string]: number } = {}; // absolute today's usage in seconds
let badgeTickerId: any = null;

async function loadLiveUsageMap() {
  try {
    const sites = await dbService.getSites();
    liveUsageMap = {};
    for (const s of sites) {
      if (s.domain) {
        liveUsageMap[s.domain] = s.timeSpentToday || 0;
      }
    }
  } catch (e) {
    console.warn("Failed to load live usage map", e);
  }
}

function formatBadgeText(totalSpent: number): string {
  if (totalSpent < 60) {
    // 0s .. 59s (1s updates)
    const seconds = Math.floor(totalSpent);
    return `${seconds}s`;
  }

  const minutes = Math.floor(totalSpent / 60);
  if (minutes < 60) {
    // 1m .. 59m (1m updates)
    return `${minutes}m`;
  }

  if (totalSpent < 10 * 3600) {
    // 1.0h .. 9.9h (6min updates = 0.1h)
    const tenths = Math.floor(totalSpent / 360);
    const hours = tenths / 10;
    return `${hours.toFixed(1)}h`;
  }

  if (totalSpent < 24 * 3600) {
    // 10h .. 23h (1h updates)
    const hours = Math.floor(totalSpent / 3600);
    return `${hours}h`;
  }

  const days = Math.floor(totalSpent / 86400);
  if (days <= 99) {
    // 1d .. 99d (1d updates)
    return `${days}d`;
  }

  // 99+
  return '99+';
}

function startBadgeTicker() {
  if (badgeTickerId) return; // Already running

  // Ticks every second for high-precision, steady and equally paced updates
  badgeTickerId = setInterval(async () => {
    if (!isWindowFocused || !activeDomain) {
      stopBadgeTicker();
      return;
    }
    await trackUsage();
  }, 1000);
}

function stopBadgeTicker() {
  if (badgeTickerId) {
    clearInterval(badgeTickerId);
    badgeTickerId = null;
  }
}

async function saveDailyHistory(targetDateStr?: string) {
  const sites = await dbService.getSites();

  // DATA-007: Improved date attribution for history records.
  // Use the explicitly passed date string (the local date when the usage was actually tracked).
  // Fallback to yesterday local date if none provided.
  const dateKey = targetDateStr || getLocalYYYYMMDD(new Date(Date.now() - 86400000));

  const historyEntry = {
    date: dateKey,
    totalTime: sites.filter(s => s.domain !== '__media-playing__' && s.domain !== '__idle-time__' && s.domain !== '__short-videos__').reduce((acc, s) => acc + (Number(s.timeSpentToday) || 0), 0),
    sites: sites
      .filter(s => (Number(s.timeSpentToday) || 0) >= 15) // Noise filter: ignore sites with < 15s usage
      .map(s => ({
        domain: s.domain,
        time: Number(s.timeSpentToday) || 0
      }))
  };

  if (historyEntry.sites.length > 0) {
    await dbService.saveHistory(historyEntry);
  }

  // Reset daily stats for all sites in a single transaction
  if (sites.length > 0) {
    const resetUpdates = sites.map(s => ({
      id: s.id,
      patches: {
        timeSpentToday: 0,
        hourlyUsage: {},
        shortVideosCount: s.domain === '__short-videos__' ? 0 : s.shortVideosCount
      }
    }));
    await dbService.patchSites(resetUpdates);
  }

  // Reset RAM buffer on daily rollover
  liveUsageMap = {};

  await cleanupHistory();
}

async function cleanupHistory() {
  const history = await dbService.getHistory();
  const now = new Date();
  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

  const dailyHistory = history.filter(h => !h.isWeekly);
  const oldDailyHistory = dailyHistory.filter(h => new Date(h.date) < ninetyDaysAgo);

  if (oldDailyHistory.length >= 7) {
    // Group by week and compress
    // For simplicity, we'll just take the oldest 7 days and make a weekly entry
    const toCompress = oldDailyHistory.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 7);
    const startDate = toCompress[0].date;
    const endDate = toCompress[toCompress.length - 1].date;

    const weeklyEntry = {
      date: `${startDate}_${endDate}`,
      totalTime: toCompress.reduce((acc, h) => acc + h.totalTime, 0),
      isWeekly: true,
      sites: [] as { domain: string; time: number }[]
    };

    // Aggregate top sites for the week
    const siteMap = new Map<string, number>();
    toCompress.forEach(h => {
      h.sites.forEach(s => {
        siteMap.set(s.domain, (siteMap.get(s.domain) || 0) + s.time);
      });
    });

    weeklyEntry.sites = Array.from(siteMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15) // Keep top 15 sites for weekly summary
      .map(([domain, time]) => ({ domain, time }));

    await dbService.saveHistory(weeklyEntry);

    // Delete compressed daily entries
    for (const h of toCompress) {
      await dbService.deleteHistory(h.date);
    }
  }
}

// Periodic tracking (Alarms used instead of setInterval for MV3 reliability)
if (typeof chrome !== 'undefined' && chrome.tabs) {
  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    stopBadgeTicker();
    await trackUsage(); // Track remaining time on previous tab
    await flushUsage(); // Flush on tab change for accuracy
    activeTabId = activeInfo.tabId;
    isWindowFocused = true;
    try {
      const tab = await chrome.tabs.get(activeTabId);
      activeTabIncognito = Boolean(tab.incognito);
      if (tab.url) {
        activeUrl = tab.url;
        await handleShortVideoUrlChange(activeTabId, tab.url, activeTabIncognito);
        const newDomain = getDomainFromUrl(tab.url);
        if (newDomain && newDomain !== activeDomain) {
          sessionStarts[newDomain] = Date.now();
        }
        activeDomain = newDomain;
        await updateBadgeForTab(activeDomain, activeTabId);
        if (activeDomain) {
          startBadgeTicker();
        }
        await handleWebstoreTabFocus(tab.url);
        if (!tab.discarded && tab.status !== 'loading' && isEligibleWebUrl(tab.url)) {
          void ensureContentScriptInjected(activeTabId);
        }
        void handleActiveFocusChangeForGuardian(activeTabId, false);
      } else {
        await handleWebstoreTabFocus(null);
        void handleActiveFocusChangeForGuardian(undefined, true);
      }
    } catch (e) {
      activeDomain = null;
      activeTabIncognito = false;
      await handleWebstoreTabFocus(null);
    }
    lastTrackingTimestamp = Date.now();
    if (chrome.storage) {
      chrome.storage.local.set({
        [STORAGE_KEYS.ACTIVE_DOMAIN]: activeDomain,
        [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp,
        [STORAGE_KEYS.SESSION_STARTS]: sessionStarts
      });
    }
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    const currentUrl = changeInfo.url || tab.url;
    if (changeInfo.url) {
      handleTabNavigatedForGuardian(tabId, changeInfo.url);
      const nextDomain = getDomainFromUrl(changeInfo.url);
      const askMap = await getAskEveryTimeTabsMap();
      const existingRecord = askMap[String(tabId)];
      if (existingRecord && (!nextDomain || !isDomainMatch(existingRecord.domain, nextDomain))) {
        await clearAskEveryTimeForTab(tabId);
      }
      chrome.tabs.sendMessage(tabId, { type: 'URL_CHANGED', url: changeInfo.url }).catch(() => { });
    }
    if (currentUrl) {
      await handlePaymentRedirection(currentUrl, tabId);
    }
    if (changeInfo.audible !== undefined) {
      await updateMediaTracking();
    }
    if (tabId === activeTabId && changeInfo.url) {
      await trackUsage();
      await flushUsage();
      activeTabIncognito = Boolean(tab.incognito);
      await handleShortVideoUrlChange(tabId, changeInfo.url, activeTabIncognito);
      stopBadgeTicker();
      isWindowFocused = true;
      activeUrl = changeInfo.url;
      const newDomain = getDomainFromUrl(changeInfo.url);
      if (newDomain && newDomain !== activeDomain) {
        sessionStarts[newDomain] = Date.now();
      }
      activeDomain = newDomain;
      await updateBadgeForTab(activeDomain, activeTabId);
      if (activeDomain) {
        startBadgeTicker();
      }
      await handleWebstoreTabFocus(changeInfo.url);
      lastTrackingTimestamp = Date.now();
      if (chrome.storage) {
        chrome.storage.local.set({
          [STORAGE_KEYS.ACTIVE_DOMAIN]: activeDomain,
          [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp,
          [STORAGE_KEYS.SESSION_STARTS]: sessionStarts
        });
      }
    }
  });

  chrome.tabs.onRemoved.addListener(async (tabId) => {
    handleTabClosedForGuardian(tabId);
    await clearAskEveryTimeForTab(tabId);
    if (chrome.storage) {
      try {
        chrome.storage.local.get(['tabUnlockedHosts'], (result) => {
          const tabUnlockedHosts = result.tabUnlockedHosts || {};
          if (tabUnlockedHosts[tabId]) {
            delete tabUnlockedHosts[tabId];
            chrome.storage.local.set({ tabUnlockedHosts });
          }
        });
      } catch (e) {
        console.error('Error cleaning up tabUnlockedHosts:', e);
      }
    }
    await updateMediaTracking();
    if (tabId === activeTabId) {
      stopBadgeTicker();
      await trackUsage();
      await flushUsage();
      activeTabId = null;
      activeDomain = null;
      activeTabIncognito = false;
      await handleWebstoreTabFocus(null);
      lastTrackingTimestamp = Date.now();
      if (chrome.storage) {
        chrome.storage.local.set({
          [STORAGE_KEYS.ACTIVE_DOMAIN]: null,
          [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp
        });
      }
    }
  });

  chrome.windows.onFocusChanged.addListener(async (windowId) => {
    stopBadgeTicker();
    await trackUsage();
    await flushUsage();
    isWindowFocused = windowId !== chrome.windows.WINDOW_ID_NONE;

    if (isWindowFocused) {
      // Re-reconcile active tab in the newly focused window
      await getInitialTab();
      if (activeDomain) {
        startBadgeTicker();
      }
      if (activeTabId) {
        try {
          const tab = await chrome.tabs.get(activeTabId);
          await handleWebstoreTabFocus(tab.url);
        } catch (e) {
          await handleWebstoreTabFocus(null);
        }
        void handleActiveFocusChangeForGuardian(activeTabId, false);
      } else {
        await handleWebstoreTabFocus(null);
        void handleActiveFocusChangeForGuardian(undefined, true);
      }
    } else {
      activeDomain = null;
      activeTabId = null;
      activeTabIncognito = false;
      await handleWebstoreTabFocus(null);
      void handleActiveFocusChangeForGuardian(undefined, true);
    }

    lastTrackingTimestamp = Date.now();
    if (chrome.storage) {
      chrome.storage.local.set({
        [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp,
        [STORAGE_KEYS.ACTIVE_DOMAIN]: activeDomain
      });
    }
  });

  if (chrome.idle) {
    chrome.idle.setDetectionInterval(60);
    chrome.idle.onStateChanged.addListener(async (newState) => {
      if (newState === 'locked' || newState === 'idle') {
        stopBadgeTicker();
        await trackUsage();
        await flushUsage();
        isWindowFocused = false;
        if (chrome.storage) {
          chrome.storage.local.set({ lastIdleStartTimestamp: Date.now() });
        }
      } else if (newState === 'active') {
        isWindowFocused = true;
        if (chrome.storage) {
          const result = await chrome.storage.local.get(['lastIdleStartTimestamp']);
          if (result.lastIdleStartTimestamp) {
            let idleDelta = (Date.now() - Number(result.lastIdleStartTimestamp)) / 1000;
            // Prevent massive spikes if asleep for days
            if (idleDelta > 14400) idleDelta = 14400;
            pendingUsage['__idle-time__'] = (pendingUsage['__idle-time__'] || 0) + idleDelta;
            chrome.storage.local.remove(['lastIdleStartTimestamp']);
          }
        }
        lastTrackingTimestamp = Date.now();
        await getInitialTab();
        if (activeDomain && isWindowFocused) {
          startBadgeTicker();
        }
        if (chrome.storage) {
          chrome.storage.local.set({ [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp });
        }
      }
    });
  }
}

async function updateMediaTracking() {
  if (typeof chrome === 'undefined' || !chrome.tabs) return;
  const tabs = await chrome.tabs.query({ audible: true });
  const nonIncognitoTabs = tabs.filter((t) => !t.incognito);
  const now = Date.now();
  const result = await chrome.storage.local.get(['lastMediaTrackingTimestamp']);
  let lastMedia = result.lastMediaTrackingTimestamp;

  if (nonIncognitoTabs.length > 0) {
    if (!lastMedia) {
      await chrome.storage.local.set({ lastMediaTrackingTimestamp: now });
    } else {
      let delta = (now - Number(lastMedia)) / 1000;
      if (delta > 14400) delta = 14400;
      if (delta > 0) {
        pendingUsage['__media-playing__'] = (pendingUsage['__media-playing__'] || 0) + delta;
        await chrome.storage.local.set({ lastMediaTrackingTimestamp: now });
      }
    }
  } else {
    if (lastMedia) {
      let delta = (now - Number(lastMedia)) / 1000;
      if (delta > 14400) delta = 14400;
      if (delta > 0) {
        pendingUsage['__media-playing__'] = (pendingUsage['__media-playing__'] || 0) + delta;
      }
      await chrome.storage.local.remove(['lastMediaTrackingTimestamp']);
    }
  }
}

// --- Alarms ---
if (typeof chrome !== 'undefined' && chrome.alarms) {
  chrome.alarms.get(ALARMS.SYNC_SERVER, (alarm) => {
    if (!alarm) chrome.alarms.create(ALARMS.SYNC_SERVER, { periodInMinutes: 5 });
  });

  chrome.alarms.get(ALARMS.USAGE_HEARTBEAT, (alarm) => {
    if (!alarm) chrome.alarms.create(ALARMS.USAGE_HEARTBEAT, { periodInMinutes: 1 });
  });

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === ALARMS.USAGE_HEARTBEAT) {
      await updateMediaTracking();
      await trackUsage();
      await flushUsage();
      await checkDayChange();

      // Update global focus session badge text every minute
      if (typeof chrome !== 'undefined' && chrome.action) {
        try {
          const focusSession = currentFocusSession;
          if (focusSession && focusSession.isActive && focusSession.endTime) {
            const now = Date.now();
            const remainingMins = Math.ceil(Math.max(0, (focusSession.endTime - now) / 1000) / 60);
            await chrome.action.setBadgeText({ text: `${remainingMins}m` });
            const isBreak = focusSession.isBreak || false;
            if (isBreak) {
              await chrome.action.setBadgeBackgroundColor({ color: '#FFFDD0' });
              if (chrome.action.setBadgeTextColor) {
                await chrome.action.setBadgeTextColor({ color: '#000000' });
              }
            } else {
              await chrome.action.setBadgeBackgroundColor({ color: '#b01313' });
              if (chrome.action.setBadgeTextColor) {
                await chrome.action.setBadgeTextColor({ color: '#ffffff' });
              }
            }
          } else {
            await chrome.action.setBadgeText({ text: '' });
            if (activeDomain && activeTabId) {
              await updateBadgeForTab(activeDomain, activeTabId);
            }
          }
        } catch (e) {
          // ignore
        }
      }
    }

    if (alarm.name.startsWith(ASK_EVERYTIME_CLOSE_PREFIX)) {
      const targetTabId = parseInt(alarm.name.slice(ASK_EVERYTIME_CLOSE_PREFIX.length), 10);
      if (!isNaN(targetTabId)) {
        const askMap = await getAskEveryTimeTabsMap();
        const record = askMap[String(targetTabId)];
        if (record && !record.unlimited && record.expiresAt && Date.now() >= record.expiresAt - 1000) {
          if (await isActiveFocusSessionRunning()) {
            await clearAskEveryTimeForTab(targetTabId);
            return;
          }
          try {
            const tab = await chrome.tabs.get(targetTabId);
            const currentDomain = tab?.url ? getDomainFromUrl(tab.url) : null;
            if (currentDomain && (isDomainMatch(record.domain, currentDomain) || isDomainMatch(currentDomain, record.domain))) {
              await clearAskEveryTimeForTab(targetTabId);
              await chrome.tabs.remove(targetTabId).catch(() => {});
            } else {
              await clearAskEveryTimeForTab(targetTabId);
            }
          } catch {
            await clearAskEveryTimeForTab(targetTabId);
          }
        }
      }
    }

    // Guardian AI: Wait & Watch re-check alarm (2 min later)
    if (alarm.name.startsWith(GUARDIAN_RECHECK_PREFIX)) {
      const targetTabId = parseInt(alarm.name.slice(GUARDIAN_RECHECK_PREFIX.length), 10);
      if (!isNaN(targetTabId)) {
        const state = await getGuardianStorageState();
        const { activeSession, isOnBreak } = resolveEffectiveSession(
          state.session,
          state.focusSession,
          state.settings,
          Date.now()
        );
        if (!activeSession || isOnBreak) return;

        await recheckTabForGuardian(targetTabId, {
          isWaitRecheck: true,
          requireActive: true,
        });
      }
    }

    // Guardian AI: Periodic 18-minute check on active tab during focus session
    if (alarm.name === ALARMS.GUARDIAN_PERIODIC_CHECK && chrome.tabs?.query) {
      const state = await getGuardianStorageState();
      const { activeSession, isOnBreak } = resolveEffectiveSession(
        state.session,
        state.focusSession,
        state.settings,
        Date.now()
      );
      if (activeSession && !isOnBreak) {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const active = tabs[0];
        if (active?.id !== undefined) {
          await recheckTabForGuardian(active.id);
        }
      } else {
        chrome.alarms.clear(ALARMS.GUARDIAN_PERIODIC_CHECK);
      }
    }

    // Guardian AI: Session ended -> show Finish/Extend completion card in active tab
    if (alarm.name === ALARMS.GUARDIAN_SESSION_END) {
      const state = await getGuardianStorageState();
      if (state.session && state.session.isActive && Date.now() >= state.session.endsAt - 1500) {
        const onBreak = Boolean(state.focusSession?.isActive && state.focusSession?.isBreak);
        if (onBreak) {
          await deactivateGuardianSessionState({
            clearBreak: false,
            breakUntil: state.focusSession?.endTime || null,
          });
        } else {
          const completed = await completeGuardianSessionToPending({ showCardOnActiveTab: true });
          if (completed) {
            speak(speechMessages.focusCompleted());
            const settings = await dbService.getSettings();
            if (settings.notifications && chrome.notifications) {
              chrome.notifications.create({
                type: 'basic',
                iconUrl: '/icons/icon128.png',
                title: chrome.i18n.getMessage('bgFocusSessionComplete') || 'Focus Session Complete',
                message: `Completed "${completed.goal}". Extend or finish in your active tab.`,
              });
            }
          }
        }
      }
    }

    if (alarm.name === 'focus-ending-soon') {
      const result = await chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION]);
      const focusSession = result[STORAGE_KEYS.FOCUS_SESSION] as any;
      if (focusSession && focusSession.isActive && !focusSession.isBreak) {
        speak(speechMessages.focusEndingSoon());
        if (chrome.notifications) {
          chrome.notifications.create('focus-extend', {
            type: 'basic',
            iconUrl: '/icons/icon128.png',
            title: chrome.i18n.getMessage('bgFocusSessionEnding') || 'Focus Session Ending Soon',
            message: chrome.i18n.getMessage('bgWouldYouLikeToExtend') || 'Would you like to extend it by 10 minutes?',
            buttons: [
              { title: 'Extend 10min' },
              { title: 'Take a break' }
            ]
          });
        }
      }
    }

    if (alarm.name === 'break-ended-reminder') {
      const result = await chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION]);
      const focusSession = result[STORAGE_KEYS.FOCUS_SESSION] as any;
      if (focusSession && !focusSession.isActive) {
        speak(speechMessages.breakEndedReminder(focusSession.duration));
      }
    }

    if (alarm.name === ALARMS.FOCUS_TIMER) {
      const result = await chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION]);
      const focusSession = result[STORAGE_KEYS.FOCUS_SESSION] as any;

      if (focusSession && focusSession.isActive) {
        const now = Date.now();
        // Allow a small margin of error (1s) for alarm timing
        if (focusSession.endTime && (now + 1000) >= focusSession.endTime) {
          const isBreak = focusSession.isBreak || false;

          if (!isBreak) {
            const completed = await completeGuardianSessionToPending({ showCardOnActiveTab: true });
            if (completed) {
              speak(speechMessages.focusCompleted());
              const settings = await dbService.getSettings();
              if (settings.notifications && chrome.notifications) {
                chrome.notifications.create({
                  type: 'basic',
                  iconUrl: '/icons/icon128.png',
                  title: chrome.i18n.getMessage('bgFocusSessionComplete') || 'Focus Session Complete',
                  message: `Completed "${completed.goal}". Extend or finish in your active tab.`,
                });
              }
            }
          } else {
            const updatedSession = { ...focusSession };
            // Voice notification for break end
            speak(speechMessages.breakEndedStartNext());
            // Schedule reminder
            chrome.alarms.create('break-ended-reminder', { delayInMinutes: 2 });

            // Break complete
            updatedSession.isBreak = false;
            updatedSession.isActive = false;
            updatedSession.endTime = null;
            updatedSession.remainingTime = focusSession.duration;

            const settings = await dbService.getSettings();
            if (settings.notifications && chrome.notifications) {
              chrome.notifications.create({
                type: 'basic',
                iconUrl: '/icons/icon128.png',
                title: chrome.i18n.getMessage('bgBreakComplete') || 'Break Complete',
                message: chrome.i18n.getMessage('bgTimeGetBack') || 'Time to get back to work!'
              });
            }

            await chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_SESSION]: updatedSession });
          }
        }
      }
    }

    if (alarm.name === ALARMS.SYNC_SERVER && currentUser) {
      // Global aggregate sync is disabled until Cloud Functions aggregation is implemented.
      // Only fetch remote config updates when needed without wiping local blockEvents.
      return;
    }
  });
}

// --- Debounced Rule Updates ---
let updateBlockingRulesTimer: any = null;
function debouncedUpdateBlockingRules() {
  if (updateBlockingRulesTimer) clearTimeout(updateBlockingRulesTimer);
  updateBlockingRulesTimer = setTimeout(() => {
    updateBlockingRules();
  }, 100); // 100ms debounce
}

// --- Blocking Logic ---
async function updateBlockingRules() {
  if (typeof chrome === 'undefined' || !chrome.storage) return;

  const rules = await getCachedRules();
  const sites = await getCachedSites();

  const shortVideoSite = sites.find(s => s.domain === '__short-videos__');
  if (shortVideoSite && shortVideoSite.shortVideoPatterns) {
    chrome.storage.local.set({ shortVideoPatterns: shortVideoSite.shortVideoPatterns });
  }

  const settings = await getCachedSettings();
  const now = new Date();
  const currentDay = now.getDay();
  const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
  const currentTimestamp = Date.now();

  const blockedByDNR: string[] = [];
  const limitedByDNR: string[] = []; // Fix [UI-003]: Track sites blocked specifically by limits
  const blockedByOverlay: string[] = [];
  const blockedByGentleNudge: string[] = [];
  const domainsToClose: string[] = [];
  const domainsToRedirect: { domain: string, redirectUrl: string }[] = [];

  // --- Quick Blocking & Individual Site Limits ---
  for (const site of sites) {
    let siteBlocked = false;
    let isLimit = false;

    // 1. Permanent Block
    if (site.isPermanentlyBlocked) {
      siteBlocked = true;
    }

    // 2. Individual Daily Limit
    if (!siteBlocked && site.dailyLimit && site.timeSpentToday >= site.dailyLimit) {
      siteBlocked = true;
      isLimit = true;
    }

    if (siteBlocked) {
      // Check if domain is temporarily unblocked via Mindfulness Challenge [LOGIC-001]
      const isTemporarilyUnblocked = Object.entries(temporaryUnblocks).some(([uDomain, expiry]) =>
        expiry > Date.now() && isDomainMatch(uDomain, site.domain)
      );

      if (isTemporarilyUnblocked) {
        siteBlocked = false;
      }
    }

    if (siteBlocked) {
      // Respect the site's chosen blocking method to avoid redundancy
      const method = site.domain === '__short-videos__' ? 'Intention' : (site.blockingMethod || 'Standard');

      switch (method) {
        case 'Rude': // Tab Close
          if (!domainsToClose.includes(site.domain)) domainsToClose.push(site.domain);
          break;
        case 'Intention': // Overlay / Challenge
          if (!blockedByOverlay.includes(site.domain)) blockedByOverlay.push(site.domain);
          break;
        case 'ScrollLock':
          // Scroll lock is a specific type of overlay/modification
          if (!blockedByOverlay.includes(site.domain)) blockedByOverlay.push(site.domain);
          break;
        case 'Standard':
        default:
          // Standard defaults to combined DNR for reliability if not specified
          if (isLimit) {
            if (!limitedByDNR.includes(site.domain)) limitedByDNR.push(site.domain);
          } else {
            if (!blockedByDNR.includes(site.domain)) blockedByDNR.push(site.domain);
          }
          break;
      }
    }
  }

  // Fetch Focus Mode specific settings
  const focusSettings = await chrome.storage.local.get([
    STORAGE_KEYS.FOCUS_ALLOWED_SITES,
    STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED,
    STORAGE_KEYS.FOCUS_SESSION
  ]);
  const fAllowed = (focusSettings[STORAGE_KEYS.FOCUS_ALLOWED_SITES] as string[]) || [];
  const fStrict = (focusSettings[STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED] as boolean) || false;
  const fSession = focusSettings[STORAGE_KEYS.FOCUS_SESSION] as any;
  const isSessionActive = fSession && fSession.isActive;

  for (const rule of rules) {
    if (!rule.isEnabled) continue;

    const websitesToBlock = new Set<string>();

    // 1. Block Now
    if (rule.methods.blockNow) {
      rule.websites.forEach(w => websitesToBlock.add(w));
    }

    // 2. Scheduled Blocking
    if (rule.methods.schedules) {
      const activeSchedule = rule.methods.schedules.find(s =>
        isScheduleActiveNow(s, currentDay, currentTime)
      );
      if (activeSchedule) {
        rule.websites.forEach(w => websitesToBlock.add(w));
      }
    }

    // 3. Usage Limits
    if (rule.methods.dailyLimits) {
      const limit = rule.methods.dailyLimits[currentDay];
      if (limit !== null && limit !== undefined) {
        if (rule.sharedPool) {
          const totalSpent = sites
            .filter(s => rule.websites.some(w => isDomainMatch(w, s.domain)))
            .reduce((acc, s) => acc + (Number(s.timeSpentToday) || 0), 0);

          if (totalSpent >= (limit as number)) {
            rule.websites.forEach(w => websitesToBlock.add(w));
          }
        } else {
          // Individual limits within the rule [LOGIC-002]
          rule.websites.forEach(domain => {
            const siteUsage = sites.find(s => isDomainMatch(s.domain, domain))?.timeSpentToday || 0;
            if (siteUsage >= (limit as number)) {
              websitesToBlock.add(domain);
            }
          });
        }
      }
    }

    // 4. Session Limit & Manual Session Timer
    if (rule.methods.sessionLimit || rule.methods.manualSessionTimer) {
      const currentTimestamp = Date.now();
      for (const domain of rule.websites) {
        const hasActiveCooldown = Object.keys(cooldowns).some(cDomain =>
          isDomainMatch(domain, cDomain) && cooldowns[cDomain] > currentTimestamp
        );
        if (hasActiveCooldown) {
          websitesToBlock.add(domain);
        }
      }
    }

    // Apply rule behaviors to identified websites
    websitesToBlock.forEach(domain => {
      // Prioritize methods just in case they have old buggy rules with multiple true values
      if (domain === '__short-videos__') {
        if (!blockedByOverlay.includes(domain)) blockedByOverlay.push(domain);
      } else if (rule.behavior?.blockRequest) {
        if (!blockedByDNR.includes(domain)) blockedByDNR.push(domain);
      } else if (rule.behavior?.redirect && rule.behavior.redirectUrl) {
        const redirectUrl = normalizeRedirectUrl(rule.behavior.redirectUrl);
        if (!domainsToRedirect.some(d => d.domain === domain)) {
          domainsToRedirect.push({ domain, redirectUrl });
        }
      } else if (rule.behavior?.closeTab) {
        if (!domainsToClose.includes(domain)) domainsToClose.push(domain);
      } else if (rule.behavior?.gentleNudge) {
        if (!blockedByGentleNudge.includes(domain)) blockedByGentleNudge.push(domain);
        triggerGentleNudgeNotification(domain, rule.name);
      } else if (rule.behavior?.showOverlay) {
        if (!blockedByOverlay.includes(domain)) blockedByOverlay.push(domain);
      } else {
        // Fallback to overlay if no behavior or legacy rule
        if (!blockedByOverlay.includes(domain)) blockedByOverlay.push(domain);
      }
    });
  }

  // Apply DNR Rules
  if (chrome.declarativeNetRequest) {
    // Optimization: Check if blocked list or settings changed before hitting browser API
    const dnrState = {
      blockedByDNR,
      limitedByDNR,
      fAllowed,
      fStrict,
      isSessionActive,
      safeSearch: settings.safeSearch
    };
    const currentHash = JSON.stringify(dnrState);

    if (currentHash === lastBlockedDomainsHash) {
      // DNR configuration same, skip update to prevent churn
    } else {
      lastBlockedDomainsHash = currentHash;

      let dnrRules: any[] = [];
      let ruleId = 1;

      // 1. Standard Rules (filtered by focus allowed list)
      // REDUNDANCY FIX: Only use DNR if redirect or network blocking is chosen
      const uniqueBlockedByDNR = Array.from(new Set(blockedByDNR)).filter(domain => {
        const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, domain));
        return !isAllowedDuringFocus;
      });

      const uniqueLimitedByDNR = Array.from(new Set(limitedByDNR)).filter(domain => {
        const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, domain));
        return !isAllowedDuringFocus;
      });

      uniqueBlockedByDNR.forEach((domain, idx) => {
        dnrRules.push({
          id: 1000 + idx,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.BLOCK
          },
          condition: {
            urlFilter: `||${domain}^`,
            resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
          }
        });
      });

      uniqueLimitedByDNR.forEach((domain, idx) => {
        dnrRules.push({
          id: 5000 + idx,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.BLOCK
          },
          condition: {
            urlFilter: `||${domain}^`,
            resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
          }
        });
      });

      // 2. Focus Mode Strict Blocking
      if (isSessionActive && fStrict) {
        // Block everything else with priority 1
        dnrRules.push({
          id: 9999,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.BLOCK
          },
          condition: {
            urlFilter: '*',
            resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
          }
        });

        // Allow whitelist + allowed sites with priority 2
        const allowedDuringFocus = Array.from(new Set(fAllowed));
        allowedDuringFocus.forEach((domain, idx) => {
          dnrRules.push({
            id: 10000 + idx,
            priority: 2,
            action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
            condition: {
              urlFilter: `||${domain}^`,
              resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
            }
          });
        });
      }

      // Add ALLOW rules for exceptions (highest priority)
      let exceptionIdx = 0;
      rules.forEach((rule: any) => {
        if (!rule.isEnabled) return;
        if (rule.exceptions) {
          Object.entries(rule.exceptions).forEach(([domain, exceptionsArray]: [string, any]) => {
            exceptionsArray.forEach((exc: string) => {
              let excClean = exc;
              const match = exc.match(/^(.*?)\s*\((.*?)\)$/);
              if (match) excClean = match[1].trim();

              // If exception is a relative path, scope it to the domain
              if (excClean.startsWith('/')) {
                excClean = `||${domain}${excClean}`;
              }

              dnrRules.push({
                id: 30000 + exceptionIdx++,
                priority: 5,
                action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
                condition: {
                  urlFilter: excClean,
                  resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
                }
              });
            });
          });
        }
      });

      // 3. Safe Search Rules
      if (settings.safeSearch) {
        const safeSearchConfigs = [
          { domain: 'google.com', param: 'safe', value: 'active' },
          { domain: 'bing.com', param: 'adlt', value: 'strict' },
          { domain: 'yahoo.com', param: 'vm', value: 'r' },
          { domain: 'duckduckgo.com', param: 'kp', value: '1' },
          { domain: 'yandex.com', param: 'family', value: 'yes' },
          { domain: 'youtube.com', param: 'safe_mode', value: 'true' }
        ];

        safeSearchConfigs.forEach((config, idx) => {
          dnrRules.push({
            id: 20000 + idx,
            priority: 3,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
              redirect: {
                transform: {
                  queryTransform: {
                    addOrReplaceParams: [{ key: config.param, value: config.value }]
                  }
                }
              }
            },
            condition: {
              urlFilter: `||${config.domain}^`,
              resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]
            }
          });
        });
      }

      const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: existingRules.map(r => r.id),
        addRules: dnrRules
      });
    }
  }

  if (chrome.storage) {
    const activeBlockedByOverlay = blockedByOverlay.filter(domain => {
      const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, domain));
      return !isAllowedDuringFocus;
    });

    const activeBlockedByGentleNudge = blockedByGentleNudge.filter(domain => {
      const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, domain));
      return !isAllowedDuringFocus;
    });

    chrome.storage.local.set({
      [STORAGE_KEYS.BLOCKED_BY_OVERLAY]: activeBlockedByOverlay,
      blockedByGentleNudge: activeBlockedByGentleNudge,
      isFocusModeActive: isSessionActive, // Not in constants yet, but good for now or I can add it
      [STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED]: fStrict,
      [STORAGE_KEYS.FOCUS_ALLOWED_SITES]: fAllowed,
      [STORAGE_KEYS.RULES]: rules // Sync rules for content script
    });

    // Ensure content script is active on pre-existing tabs that need overlay enforcement
    if (chrome.tabs?.query) {
      void ensureContentScriptForActiveTabs();
      const overlayMethodRules = rules.filter(
        (r: any) =>
          r.isEnabled &&
          Array.isArray(r.websites) &&
          (r.methods?.challengeGate || r.methods?.manualSessionTimer || r.methods?.interruptMode)
      );
      const needsOverlayMatchingTabs =
        activeBlockedByOverlay.length > 0 ||
        (isSessionActive && fStrict) ||
        overlayMethodRules.length > 0;
      if (needsOverlayMatchingTabs) {
        chrome.tabs
          .query({ url: ['http://*/*', 'https://*/*'] })
          .then((openTabs) => {
            for (const t of openTabs) {
              if (t.id === undefined || !t.url || t.discarded || t.status === 'loading') continue;
              if (!isEligibleWebUrl(t.url)) continue;
              const tabDomain = getDomainFromUrl(t.url);
              if (!tabDomain) continue;
              const matchesFocusStrict =
                isSessionActive && fStrict && !fAllowed.some((a) => isDomainMatch(a, tabDomain));
              const matchesOverlay = activeBlockedByOverlay.some((d) => isDomainMatch(d, tabDomain));
              const matchesMethodRule = overlayMethodRules.some((r: any) =>
                r.websites.some((w: string) => isDomainMatch(w, tabDomain))
              );
              if (matchesFocusStrict || matchesOverlay || matchesMethodRule) {
                void ensureContentScriptInjected(t.id);
              }
            }
          })
          .catch(() => {});
      }
    }
  }

  // Close tabs if needed
  if (domainsToClose.length > 0 && chrome.tabs) {
    const activeDomainsToClose = domainsToClose.filter(domain => {
      const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, domain));
      return !isAllowedDuringFocus;
    });

    if (activeDomainsToClose.length > 0) {
      // Optimize query to only get web pages
      const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
      tabs.forEach(tab => {
        if (tab.id && tab.url) {
          const url = new URL(tab.url);
          const domain = url.hostname.replace('www.', '');
          if (activeDomainsToClose.some(d => isDomainMatch(d, domain))) {
            const isExcepted = rules.some((r: any) =>
              r.isEnabled && r.websites.some((w: string) => isDomainMatch(w, domain)) &&
              r.exceptions && Object.keys(r.exceptions).some(domainKey =>
                isDomainMatch(domainKey, domain) && r.exceptions[domainKey].some((e: string) => isUrlMatch(e, tab.url!))
              )
            );
            if (!isExcepted) {
              chrome.tabs.remove(tab.id).catch(() => { /* Ignore: Tab might have been closed */ });
            }
          }
        }
      });
    }
  }

  // Redirect tabs if needed
  if (domainsToRedirect.length > 0 && chrome.tabs) {
    const activeDomainsToRedirect = domainsToRedirect.filter(item => {
      const isAllowedDuringFocus = isSessionActive && fAllowed.some(d => isDomainMatch(d, item.domain));
      return !isAllowedDuringFocus;
    });

    if (activeDomainsToRedirect.length > 0) {
      // Optimize query to only get web pages
      const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
      tabs.forEach(tab => {
        if (tab.id && tab.url) {
          const url = new URL(tab.url);
          const domain = url.hostname.replace('www.', '');

          let redirectUrl: string | null = null;

          const redirectMatch = activeDomainsToRedirect.find(item => isDomainMatch(domain, item.domain));
          if (redirectMatch) {
            redirectUrl = redirectMatch.redirectUrl;
          }

          if (redirectUrl) {
            const isExcepted = rules.some((r: any) =>
              r.isEnabled && r.websites.some((w: string) => isDomainMatch(w, domain)) &&
              r.exceptions && Object.keys(r.exceptions).some(domainKey =>
                isDomainMatch(domainKey, domain) && r.exceptions[domainKey].some((e: string) => isUrlMatch(e, tab.url!))
              )
            );
            // Prevent reload loops and exceptions
            if (!isExcepted && !tab.url.includes(redirectUrl)) {
              chrome.tabs.update(tab.id, { url: redirectUrl }).catch(() => { /* Ignore: Tab might have been closed */ });
            }
          }
        }
      });
    }
  }
}

async function updateBadgeForTab(domain: string | null, tabId: number | null) {
  if (!domain || !tabId || typeof chrome === 'undefined' || !chrome.action) return;

  try {
    const focusSession = currentFocusSession;

    if (focusSession && focusSession.isActive && focusSession.endTime) {
      const now = Date.now();
      const remainingSeconds = Math.max(0, Math.round((focusSession.endTime - now) / 1000));
      const m = Math.floor(remainingSeconds / 60);
      const s = remainingSeconds % 60;
      const badgeText = `${m}:${s.toString().padStart(2, '0')}`;

      await chrome.action.setBadgeText({ text: badgeText, tabId });
      const isBreak = focusSession.isBreak || false;
      if (isBreak) {
        await chrome.action.setBadgeBackgroundColor({ color: '#FFFDD0', tabId });
        if (chrome.action.setBadgeTextColor) {
          await chrome.action.setBadgeTextColor({ color: '#000000', tabId });
        }
      } else {
        await chrome.action.setBadgeBackgroundColor({ color: '#b01313', tabId });
        if (chrome.action.setBadgeTextColor) {
          await chrome.action.setBadgeTextColor({ color: '#ffffff', tabId });
        }
      }
      return;
    }

    // Check if the actual URL for this tab is the chrome new tab page
    let url = '';
    if (tabId === activeTabId && activeUrl) {
      url = activeUrl;
    } else {
      try {
        const tab = await chrome.tabs.get(tabId);
        url = tab?.url || '';
      } catch (e) {
        // ignore
      }
    }

    const isNewTabPage = url.startsWith('chrome://newtab') ||
      url.startsWith('chrome-search://local-ntp') ||
      url.startsWith('about:newtab');

    if (isNewTabPage) {
      await chrome.action.setBadgeText({ text: '', tabId });
      return;
    }

    const totalSpent = liveUsageMap[domain] || 0;
    const badgeText = formatBadgeText(totalSpent);

    await chrome.action.setBadgeText({ text: badgeText, tabId });
    await chrome.action.setBadgeBackgroundColor({ color: '#18181b', tabId }); // Zinc-900 (black)
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#ffffff', tabId });
    }
  } catch (e) {
    // Ignore context errors
  }
}

let isTracking = false;
async function trackUsage(fixedAmount?: number, skipInitWait?: boolean) {
  if (isTracking) return;
  isTracking = true;
  try {
    if (!skipInitWait) {
      await extensionInitPromise;
    }

    if (!activeDomain || !isWindowFocused) {
      lastTrackingTimestamp = Date.now();
      if (chrome.storage) {
        chrome.storage.local.set({ [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp });
      }
      return;
    }

    // Idle Guard removed per user request

    const now = Date.now();
    let durationInSeconds = 0;

    if (fixedAmount !== undefined) {
      durationInSeconds = fixedAmount;
    } else {
      // Calculate delta for event-based tracking (High Precision)
      durationInSeconds = (now - lastTrackingTimestamp) / 1000;

      // Fix [DATA-003]: Usage Spike Reconcile
      if (durationInSeconds > 14400) { // > 4 hours gap is likely suspension/sleep
        durationInSeconds = 60; // Assume 1 minute of activity before sleep/suspend
      } else if (durationInSeconds > 1800) { // > 30 minutes gap
        durationInSeconds = 300; // clamp to 5 mins
      }
    }

    durationInSeconds = Number(durationInSeconds) || 0;

    if (durationInSeconds < 0.1) {
      // Noise filter: skip very small deltas (< 100ms) but update timestamp to keep chain
      lastTrackingTimestamp = now;
      return;
    }

    const currentDay = new Date().getDay();
    const currentTime = `${new Date().getHours().toString().padStart(2, '0')}:${new Date().getMinutes().toString().padStart(2, '0')}`;

    // Skip website usage stats logging while browsing inside an Incognito window;
    // blocking, session limits, daily limits, focus timers, and Guardian AI still run below.
    if (!activeTabIncognito) {
      // Update site time in RAM buffer
      pendingUsage[activeDomain] = (Number(pendingUsage[activeDomain]) || 0) + durationInSeconds;
      liveUsageMap[activeDomain] = (Number(liveUsageMap[activeDomain]) || 0) + durationInSeconds;

      if (activeUrl) {
        const videoInfo = await getShortVideoInfo(activeUrl);
        if (videoInfo.isShortVideo) {
          pendingUsage['__short-videos__'] = (Number(pendingUsage['__short-videos__']) || 0) + durationInSeconds;
          liveUsageMap['__short-videos__'] = (Number(liveUsageMap['__short-videos__']) || 0) + durationInSeconds;
        }
      }
    }

    // Prevent double counting during concurrent async execution
    lastTrackingTimestamp = now;

    // Check Rules
    const rules = await getCachedRules();
    const sites = await getCachedSites();

    // Find the most specific site configuration for the active domain
    const site = sites
      .filter(s => isDomainMatch(s.domain, activeDomain))
      .sort((a, b) => b.domain.length - a.domain.length)[0];

    await updateBadgeForTab(activeDomain, activeTabId);

    for (const rule of rules) {
      // Fix [EXT-005]: Use isDomainMatch for session/rule tracking
      const matchesRule = rule.websites.some(w => isDomainMatch(w, activeDomain));
      if (!rule.isEnabled || !matchesRule) continue;

      // Check if temporarily unblocked via Mindfulness Challenge [LOGIC-001]
      const isTemporarilyUnblocked = Object.entries(temporaryUnblocks).some(([uDomain, expiry]) =>
        expiry > Date.now() && isDomainMatch(uDomain, activeDomain)
      );
      if (isTemporarilyUnblocked) continue;

      // Session Limit Tracking
      if (rule.methods.sessionLimit || rule.methods.manualSessionTimer) {
        const sessionStart = sessionStarts[activeDomain] || now;
        if (!sessionStarts[activeDomain]) {
          sessionStarts[activeDomain] = sessionStart;
          if (chrome.storage) {
            chrome.storage.local.set({ [STORAGE_KEYS.SESSION_STARTS]: sessionStarts });
          }
        }

        const sessionDuration = Math.floor((now - sessionStart) / 1000);

        // Check for manual session override
        let manualDuration: number | undefined;
        if (chrome.storage) {
          const manualResult = await chrome.storage.local.get([`manual_session_${activeDomain}`]);
          manualDuration = manualResult[`manual_session_${activeDomain}`] as number | undefined;
        }

        const targetDuration = manualDuration || (rule.methods.sessionLimit ? rule.methods.sessionLimit.duration : Infinity);

        if (sessionDuration >= targetDuration) {
          const cooldown = rule.methods.sessionLimit ? rule.methods.sessionLimit.cooldown : 300; // Default 5 mins for manual
          cooldowns[activeDomain] = now + (cooldown * 1000);
          if (chrome.storage) {
            chrome.storage.local.set({ [STORAGE_KEYS.COOLDOWNS]: cooldowns });
            delete sessionStarts[activeDomain];
            chrome.storage.local.remove([`manual_session_${activeDomain}`]);
            chrome.storage.local.set({ [STORAGE_KEYS.SESSION_STARTS]: sessionStarts });
          }

          if (rule.behavior?.closeTab && activeTabId && chrome.tabs) {
            chrome.tabs.remove(activeTabId).catch(() => { /* Ignore */ });
          }
          if (rule.behavior?.redirect && rule.behavior.redirectUrl && activeTabId && chrome.tabs) {
            const redirectUrl = normalizeRedirectUrl(rule.behavior.redirectUrl);
            chrome.tabs.update(activeTabId, { url: redirectUrl }).catch(() => { /* Ignore */ });
          }
        }
      }

      // Daily Limit
      if (rule.methods.dailyLimits) {
        const limit = rule.methods.dailyLimits[currentDay] as number | null;
        if (limit !== null && limit !== undefined) {
          let timeSpent = 0;
          if (rule.sharedPool) {
            timeSpent = sites
              .filter(s => rule.websites.some(w => isDomainMatch(w, s.domain)))
              .reduce((acc, s) => acc + s.timeSpentToday + (pendingUsage[s.domain] || 0), 0);
          } else {
            timeSpent = (sites.find(s => isDomainMatch(s.domain, activeDomain))?.timeSpentToday || 0) + (pendingUsage[activeDomain] || 0);
          }

          const remaining = limit - timeSpent;
          const warningThreshold = Math.min(60, Math.max(15, Math.floor(limit * 0.20)));
          if (remaining > 0 && remaining <= warningThreshold) {
            triggerPreBlockWarning(activeDomain, activeTabId, remaining);
          }

          if (timeSpent >= limit) {
            if (rule.behavior?.closeTab && activeTabId && chrome.tabs) {
              chrome.tabs.remove(activeTabId).catch(() => { });
            } else if (rule.behavior?.redirect && rule.behavior.redirectUrl && activeTabId && chrome.tabs) {
              const redirectUrl = normalizeRedirectUrl(rule.behavior.redirectUrl);
              chrome.tabs.update(activeTabId, { url: redirectUrl }).catch(() => { });
            }
          }
        }
      }
    }

    // Check individual site daily limit for pre-block warning
    if (site && site.dailyLimit) {
      const siteTotal = (site.timeSpentToday || 0) + (pendingUsage[activeDomain] || 0);
      const remaining = site.dailyLimit - siteTotal;
      const warningThreshold = Math.min(60, Math.max(15, Math.floor(site.dailyLimit * 0.20)));
      if (remaining > 0 && remaining <= warningThreshold) {
        triggerPreBlockWarning(activeDomain, activeTabId, remaining);
      }
    }

    debouncedUpdateBlockingRules();
    // PERF-002: Removed frequent chrome.storage.local.set from every pulse (1s)
    // Usage is now persisted via flushUsage (10s) or on session events
  } finally {
    isTracking = false;
  }
}

// Listen for database updates from within background script and via BroadcastChannel
dbService.onUpdate(() => {
  debouncedUpdateBlockingRules();
});

// --- Focus Session Tab Management ---
async function checkFocusTab(tabId: number, urlStr: string) {
  if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.storage) return;

  // Don't process internal pages
  if (!urlStr || urlStr.startsWith('chrome-extension://') || urlStr.startsWith('chrome://')) return;

  const { focusSession, focusAllowedSites, isBlockAllExceptEnabled, focusClosedTabs } = await chrome.storage.local.get([
    STORAGE_KEYS.FOCUS_SESSION,
    STORAGE_KEYS.FOCUS_ALLOWED_SITES,
    STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED,
    STORAGE_KEYS.FOCUS_CLOSED_TABS
  ]);
  const session = focusSession as any;
  if (!session?.isActive || !isBlockAllExceptEnabled) return;

  const allowed = (focusAllowedSites as string[]) || [];
  const newlyClosed: string[] = (focusClosedTabs as string[]) || [];

  try {
    const url = new URL(urlStr);
    const domain = url.hostname.replace('www.', '');
    const isAllowed = allowed.some(a => isDomainMatch(a, domain));

    if (!isAllowed) {
      newlyClosed.push(urlStr);
      chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_CLOSED_TABS]: newlyClosed });
      chrome.tabs.remove(tabId).catch(() => { /* Ignore */ });
    }
  } catch (e) { }
}

async function manageFocusTabs() {
  if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.storage) return;

  const { focusSession, focusAllowedSites, isBlockAllExceptEnabled, focusClosedTabs } = await chrome.storage.local.get([
    STORAGE_KEYS.FOCUS_SESSION,
    STORAGE_KEYS.FOCUS_ALLOWED_SITES,
    STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED,
    STORAGE_KEYS.FOCUS_CLOSED_TABS
  ]);
  const session = focusSession as any;
  if (!session?.isActive || !isBlockAllExceptEnabled) return;

  const allowed = (focusAllowedSites as string[]) || [];
  // Optimize query to only get web pages
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file://*/*"] });
  const newlyClosed: string[] = (focusClosedTabs as string[]) || [];

  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;

    // Safety check already handled by URL filter but kept for robustness
    if (tab.url.startsWith('chrome-extension://') || tab.url.startsWith('chrome://')) continue;

    try {
      const url = new URL(tab.url);
      const domain = url.hostname.replace('www.', '');
      const isAllowed = allowed.some(a => isDomainMatch(a, domain));

      if (!isAllowed) {
        // Save URL before closing
        newlyClosed.push(tab.url);
        chrome.tabs.remove(tab.id).catch(() => { /* Ignore */ });
      }
    } catch (e) { }
  }

  if (newlyClosed.length > ((focusClosedTabs as string[])?.length || 0)) {
    chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_CLOSED_TABS]: newlyClosed });
  }
}

async function reloadFocusTabs() {
  if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.storage) return;

  const { focusClosedTabs } = await chrome.storage.local.get([STORAGE_KEYS.FOCUS_CLOSED_TABS]);
  const closedUrls = (focusClosedTabs as string[]) || [];

  if (closedUrls.length > 0) {
    for (const url of closedUrls) {
      chrome.tabs.create({ url, active: false }).catch(() => { /* Ignore */ });
    }
    // Clear the memory
    chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_CLOSED_TABS]: [] });
  }
}

// Listen for tab updates to freeze new tabs during focus
if (typeof chrome !== 'undefined' && chrome.tabs) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url) {
      checkFocusTab(tabId, changeInfo.url);
    } else if (changeInfo.status === 'loading' && tab.url) {
      checkFocusTab(tabId, tab.url);
    }
  });
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id && tab.url) {
      checkFocusTab(tab.id, tab.url);
    }
  });
}

let creatingOffscreen: Promise<void> | null = null;
async function ensureOffscreenDocument() {
  if (typeof chrome === 'undefined' || !chrome.offscreen) return;
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl]
  });

  if (existingContexts.length > 0) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: 'Play focus sound loops in the background'
  });
  await creatingOffscreen;
  creatingOffscreen = null;
}

async function syncAudioState() {
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.FOCUS_SESSION,
    STORAGE_KEYS.IS_SOUND_ENABLED,
    STORAGE_KEYS.SELECTED_SOUND,
    STORAGE_KEYS.SOUND_VOLUME
  ]);

  const focusSession = data[STORAGE_KEYS.FOCUS_SESSION] as any;
  const isSoundEnabled = data[STORAGE_KEYS.IS_SOUND_ENABLED] ?? true;
  const selectedSound = (data[STORAGE_KEYS.SELECTED_SOUND] as string) ?? 'rain';
  const userVolume = data[STORAGE_KEYS.SOUND_VOLUME] ?? 0.5;

  const isActiveSession = focusSession?.isActive;
  const isBreak = focusSession?.isBreak;

  if (!isActiveSession) {
    if (typeof chrome !== 'undefined' && chrome.offscreen) {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'STOP_AUDIO' }).catch(() => { });
    }
  } else {
    const shouldPlayLoud = isSoundEnabled && !isBreak;

    // If we shouldn't play sound, stop it entirely. Do NOT play silent audio.
    if (!shouldPlayLoud) {
      if (typeof chrome !== 'undefined' && chrome.offscreen) {
        await chrome.runtime.sendMessage({ target: 'offscreen', type: 'STOP_AUDIO' }).catch(() => { });
      }
      return;
    }

    const builtInSounds = ['rain', 'fire', 'breeze'];
    let audioUrl = '';

    if (builtInSounds.includes(selectedSound)) {
      audioUrl = chrome.runtime.getURL(`sounds/${selectedSound}.opus`);
    } else {
      audioUrl = `IDB:${selectedSound}`;
      if (!audioUrl) audioUrl = chrome.runtime.getURL(`sounds/rain.mp3`);
    }

    const finalVolume = userVolume;

    try {
      await ensureOffscreenDocument();
      void prewarmOnDeviceRolesInBackground(true);
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'PLAY_AUDIO',
        audioUrl,
        volume: finalVolume
      });
    } catch (e) {
      console.error("Failed to play audio offscreen", e);
    }
  }
}

// Listen for storage changes to update rules and alarms
if (typeof chrome !== 'undefined' && chrome.storage) {
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.lastUpdatedRules || changes.isFocusModeOn || changes.focusWhitelist || changes.focusAllowedSites || changes.isBlockAllExceptEnabled || changes.focusSession) {
      debouncedUpdateBlockingRules();

      // If strict mode or allowed sites changed during an active session, update tabs
      if (changes.isBlockAllExceptEnabled || changes.focusAllowedSites) {
        manageFocusTabs();
      }
    }

    if (changes.focusSession || changes.isSoundEnabled || changes.selectedSound || changes.soundVolume) {
      syncAudioState();
    }

    if (changes.focusSession && chrome.alarms) {
      const session = changes.focusSession.newValue as any;
      const oldSession = changes.focusSession.oldValue as any;

      const sessionStarted = session?.isActive && !oldSession?.isActive;
      const sessionEnded = !session?.isActive && oldSession?.isActive;

      // Voice notifications for manual changes
      if (sessionStarted) {
        chrome.alarms.clear('break-ended-reminder');
        if (!session.isBreak) {
          if (session.remainingTime < session.duration) {
            speak(speechMessages.focusResumed());
          } else {
            speak(speechMessages.startingFocus(session.duration));
          }
        } else {
          const durationMins = Math.round(session.remainingTime / 60);
          if (durationMins >= 10) {
            speak(speechMessages.longBreakStarted(session.remainingTime));
          } else {
            speak(speechMessages.shortBreakStarted(session.remainingTime));
          }
        }
      } else if (sessionEnded) {
        if (!oldSession.isBreak && oldSession.startTime && !session.isBreak && session.remainingTime === session.duration) {
          speak(speechMessages.timerReset());
        } else if (!oldSession.isBreak && session.remainingTime > 1 && session.remainingTime < oldSession.duration && !session.isBreak) {
          speak(speechMessages.focusPaused());
        } else if (!oldSession.isBreak && !session.isBreak && oldSession.startTime) {
          speak(speechMessages.focusCancelled());
        }
      }

      if (sessionStarted) {
        manageFocusTabs();
      } else if (sessionEnded) {
        reloadFocusTabs();

        // Manual stop or Pause? 
        // If it was stopped manually before the timer finished, save partial progress
        if (oldSession && !oldSession.isBreak && oldSession.startTime && !session.isBreak && session.remainingTime > 0) {
          const now = Date.now();
          const elapsed = Math.round((now - oldSession.startTime) / 1000);
          const duration = Math.min(elapsed, oldSession.duration);

          if (duration > 5) { // Only save if more than 5 seconds spent
            const historyEntry = {
              id: oldSession.sessionId || Math.random().toString(36).substr(2, 9),
              startTime: oldSession.startTime,
              duration: duration,
              targetDuration: oldSession.duration,
              mode: oldSession.mode,
              ruleId: oldSession.ruleId,
              completed: session.remainingTime <= 1, // Consider it completed if near end
              task: oldSession.task,
              taskId: oldSession.taskId
            };
            dbService.saveFocusHistory(historyEntry);
          }
        }
      }

      // Keep Guardian AI unified with Deep Work focusSession transitions
      void syncGuardianFromFocusSessionChange(oldSession, session);

      if (session && session.isActive && session.endTime) {
        chrome.alarms.create(ALARMS.FOCUS_TIMER, { when: session.endTime });
        if (!session.isBreak) {
          const soonTime = session.endTime - 20000; // 20 seconds before
          if (soonTime > Date.now()) {
            chrome.alarms.create('focus-ending-soon', { when: soonTime });
          }
        }
      } else {
        chrome.alarms.clear(ALARMS.FOCUS_TIMER);
        chrome.alarms.clear('focus-ending-soon');
      }
    }
  });
}

// --- Message Handling ---
if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'GET_WELCOME_SETTINGS') {
      dbService
        .getSettings()
        .then((settings) => {
          cachedSettings = settings;
          if (sendResponse) sendResponse({ ok: true, settings });
        })
        .catch(() => {
          if (sendResponse) sendResponse({ ok: false });
        });
      return true;
    }

    if (message.type === 'UPDATE_WELCOME_SETTINGS' && message.patches) {
      dbService
        .getSettings()
        .then(async (current) => {
          const next: Settings = { ...current, ...(message.patches as Partial<Settings>) };
          await dbService.saveSettings(next);
          cachedSettings = next;
          if (chrome.storage?.local) {
            await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
          }
          if (sendResponse) sendResponse({ ok: true, settings: next });
        })
        .catch(() => {
          if (sendResponse) sendResponse({ ok: false });
        });
      return true;
    }

    if (message.type === 'CHECK_SITE_POLICIES' && message.url) {
      const tabId = sender?.tab?.id;
      const domain = String(message.domain || getDomainFromUrl(message.url) || '');
      (async () => {
        if (!domain || !isEligibleWebUrl(message.url)) {
          return {
            ok: true,
            isDistracting: false,
            grayscale: false,
            shouldAskEveryTime: false,
            activeAllowance: null,
          };
        }

        const [categoryIndex, settings, askMap, blockedByRule, isFocusSessionRunning] = await Promise.all([
          dbService.getCategory(domain).catch(() => undefined),
          dbService.getSettings(),
          getAskEveryTimeTabsMap(),
          isDomainBlockedByActiveRulesOrFocus(domain, message.url, tabId),
          isActiveFocusSessionRunning(),
        ]);
        cachedSettings = settings;

        const isDistracting = isCommonlyDistractingSite(domain, categoryIndex, message.url);
        const grayscale = isDistracting && Boolean(settings.grayscaleMode);
        const askEveryTimeEnabled = settings.askEveryTime !== false;

        let shouldAskEveryTime = false;
        let activeAllowance: AskEveryTimeTabRecord | null = null;

        if (
          isDistracting &&
          askEveryTimeEnabled &&
          !blockedByRule &&
          !isFocusSessionRunning &&
          tabId !== undefined
        ) {
          const existing = askMap[String(tabId)];
          const sameDomain =
            existing &&
            (isDomainMatch(existing.domain, domain) || isDomainMatch(domain, existing.domain));

          if (sameDomain && existing.unlimited) {
            activeAllowance = existing;
            shouldAskEveryTime = false;
          } else if (sameDomain && existing.expiresAt && existing.expiresAt > Date.now()) {
            activeAllowance = existing;
            shouldAskEveryTime = false;
          } else {
            if (existing) {
              await clearAskEveryTimeForTab(tabId);
            }
            shouldAskEveryTime = true;
          }
        }

        return {
          ok: true,
          isDistracting,
          grayscale,
          shouldAskEveryTime,
          activeAllowance,
        };
      })()
        .then((res) => {
          if (sendResponse) sendResponse(res);
        })
        .catch(() => {
          if (sendResponse) {
            sendResponse({
              ok: false,
              isDistracting: false,
              grayscale: false,
              shouldAskEveryTime: false,
              activeAllowance: null,
            });
          }
        });
      return true;
    }

    if (message.type === 'ASK_EVERYTIME_SET_LIMIT' && message.domain) {
      const tabId = sender?.tab?.id;
      const domain = String(message.domain);
      const unlimited = Boolean(message.unlimited);
      (async () => {
        if (tabId === undefined) {
          return { ok: true, unlimited, expiresAt: null };
        }
        const map = await getAskEveryTimeTabsMap();
        if (unlimited) {
          const record: AskEveryTimeTabRecord = { domain, unlimited: true, expiresAt: null };
          await saveAskEveryTimeTabsMap({ ...map, [String(tabId)]: record });
          if (chrome.alarms?.clear) {
            await chrome.alarms.clear(`${ASK_EVERYTIME_CLOSE_PREFIX}${tabId}`).catch(() => {});
          }
          return { ok: true, unlimited: true, expiresAt: null };
        }

        const rawSec = Number(message.durationSeconds) || 300;
        const clampedSec = Math.max(10, Math.min(8 * 3600, Math.round(rawSec)));
        const expiresAt = Date.now() + clampedSec * 1000;
        const record: AskEveryTimeTabRecord = { domain, unlimited: false, expiresAt };
        await saveAskEveryTimeTabsMap({ ...map, [String(tabId)]: record });
        if (chrome.alarms?.create) {
          await chrome.alarms.clear(`${ASK_EVERYTIME_CLOSE_PREFIX}${tabId}`).catch(() => {});
          chrome.alarms.create(`${ASK_EVERYTIME_CLOSE_PREFIX}${tabId}`, { when: expiresAt });
        }
        return { ok: true, unlimited: false, expiresAt };
      })().then((res) => {
        if (sendResponse) sendResponse(res);
      });
      return true;
    }

    if (message.type === 'ASK_EVERYTIME_TIMER_EXPIRED') {
      const tabId = sender?.tab?.id;
      (async () => {
        if (tabId === undefined) return;
        const askMap = await getAskEveryTimeTabsMap();
        const record = askMap[String(tabId)];
        if (!record || record.unlimited || !record.expiresAt || Date.now() < record.expiresAt - 1000) {
          return;
        }
        if (await isActiveFocusSessionRunning()) {
          await clearAskEveryTimeForTab(tabId);
          return;
        }
        try {
          const tab = await chrome.tabs.get(tabId);
          const currentDomain = tab?.url ? getDomainFromUrl(tab.url) : null;
          if (currentDomain && (isDomainMatch(record.domain, currentDomain) || isDomainMatch(currentDomain, record.domain))) {
            await clearAskEveryTimeForTab(tabId);
            await chrome.tabs.remove(tabId).catch(() => {});
          }
        } catch {
          await clearAskEveryTimeForTab(tabId);
        }
      })().then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'ASK_EVERYTIME_CLOSE_TAB') {
      const tabId = sender?.tab?.id;
      (async () => {
        if (tabId !== undefined) {
          await clearAskEveryTimeForTab(tabId);
          await chrome.tabs.remove(tabId).catch(() => {});
        }
      })().then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'INJECT_OVERLAY_MODULES') {
      const tabId = sender?.tab?.id;
      const bundles = Array.isArray(message.bundles) ? message.bundles : [];
      if (sender?.tab?.url && !isEligibleWebUrl(sender.tab.url)) {
        if (sendResponse) sendResponse({ ok: false });
        return;
      }
      if (tabId !== undefined && bundles.length > 0) {
        injectOverlayBundles(tabId, bundles).then((ok) => {
          if (sendResponse) sendResponse({ ok });
        });
        return true;
      }
      if (sendResponse) sendResponse({ ok: false });
      return;
    }

    if (message.type === 'GUARDIAN_OPEN_GOAL_PROMPT') {
      const tabId = sender?.tab?.id;
      if (sender?.tab?.url && !isEligibleWebUrl(sender.tab.url)) {
        if (sendResponse) sendResponse({ ok: false });
        return;
      }
      if (tabId !== undefined) {
        openGoalPromptOnTab(tabId, {
          reasonText: message.reasonText,
          defaultStrictMode: Boolean(message.defaultStrictMode),
        }).then((ok) => {
          if (sendResponse) sendResponse({ ok });
        });
        return true;
      }
      if (sendResponse) sendResponse({ ok: false });
      return;
    }

    if (message.type === 'EVALUATE_TAB_GUARDIAN') {
      const tabId = sender?.tab?.id;
      if (tabId !== undefined && message.url) {
        evaluateTabForGuardian(
          tabId,
          {
            url: message.url,
            domain: message.domain || getDomainFromUrl(message.url) || '',
            title: message.title || '',
            headings: message.headings || '',
            snippet: message.snippet || '',
          },
          Boolean(message.forceRecheck)
        ).finally(() => {
          if (sendResponse) sendResponse({ ok: true });
        });
        return true;
      }
    }

    if (message.type === 'VALIDATE_GUARDIAN_GOAL') {
      getGuardianStorageState()
        .then(({ settings }) =>
          validateFocusGoal(String(message.goal || ''), {
            inferenceMode: normalizeInferencePreference(settings?.aiInferenceMode),
            cloudModel: normalizeCloudModel(settings?.aiCloudModel),
          })
        )
        .then((result) => {
          if (sendResponse) sendResponse(result);
        })
        .catch(() => {
          if (sendResponse) sendResponse({ valid: true, fallbackAllowed: true });
        });
      return true;
    }

    if (message.type === 'GUARDIAN_DISMISS_PROMPT') {
      dismissGuardianPromptForSession().then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'FINISH_GUARDIAN_SESSION') {
      finishCompletedSessionInBackground(sender?.tab?.id).then((stats) => {
        if (sendResponse) sendResponse({ ok: Boolean(stats), stats });
      });
      return true;
    }

    if (message.type === 'DISMISS_GUARDIAN_COMPLETION') {
      dismissPendingCompletionInBackground().then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'START_GUARDIAN_SESSION' && message.goal) {
      startGuardianSessionInBackground(
        message.goal,
        Number(message.durationMinutes) || 45,
        Boolean(message.strictMode),
        sender?.tab?.id,
        { replaceExisting: Boolean(message.replaceExisting) }
      ).then((session) => {
        if (sendResponse) sendResponse({ ok: true, session });
      });
      return true;
    }

    if (message.type === 'END_GUARDIAN_SESSION') {
      deactivateGuardianSessionState({ clearBreak: true }).then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'EXTEND_GUARDIAN_SESSION') {
      extendGuardianSessionInBackground(Number(message.minutes) || 15).then((session) => {
        if (sendResponse) sendResponse({ ok: Boolean(session), session });
      });
      return true;
    }

    if (message.type === 'UPDATE_GUARDIAN_GOAL' && message.goal) {
      updateGuardianGoalInBackground(String(message.goal)).then((session) => {
        if (sendResponse) sendResponse({ ok: Boolean(session), session });
      });
      return true;
    }

    if (message.type === 'GUARDIAN_CHAT_START_TURN' && message.payload) {
      void startGuardianChatTurnInBackground(message.payload);
      if (sendResponse) sendResponse({ ok: true });
      return;
    }

    if (message.type === 'GUARDIAN_CHAT_STOP_TURN') {
      stopGuardianChatTurnInBackground(message.threadId).then(() => {
        if (sendResponse) sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'PREWARM_GUARDIAN_AI') {
      getGuardianStorageState()
        .then(({ settings, pendingAppeal }) => {
          const mode = normalizeInferencePreference(settings?.aiInferenceMode);
          if (pendingAppeal) {
            return guardianAIService.prewarmAppealSession(mode);
          }
          return guardianAIService.prewarmGeneralSession(mode);
        })
        .catch(() => false);
      if (sendResponse) sendResponse({ ok: true });
      return;
    }

    if (message.type === 'PREWARM_AI1_STAGE1') {
      getGuardianStorageState()
        .then(({ settings }) => {
          const mode = normalizeInferencePreference(settings?.aiInferenceMode);
          return prewarmFocusDecisionModel(mode, { includeGoalValidation: false });
        })
        .catch(() => {});
      if (sendResponse) sendResponse({ ok: true });
      return;
    }

    if (message.type === 'PREWARM_GOAL_VALIDATION') {
      getGuardianStorageState()
        .then(({ settings }) => {
          const mode = normalizeInferencePreference(settings?.aiInferenceMode);
          return prewarmGoalValidationModel(mode);
        })
        .catch(() => false);
      if (sendResponse) sendResponse({ ok: true });
      return;
    }

    if (message.type === 'GUARDIAN_CHAT_CONFIRM_ACTION' && message.payload) {
      confirmGuardianActionInBackground(message.payload)
        .then((res) => {
          if (sendResponse) sendResponse(res);
        })
        .catch((err) => {
          if (sendResponse) {
            sendResponse({
              ok: false,
              summary: '',
              error: err instanceof Error ? err.message : 'Action failed',
            });
          }
        });
      return true;
    }

    if (message.type === 'GRANT_GUARDIAN_BREAK') {
      grantGuardianBreakInBackground(Number(message.minutes) || 10).then((breakUntil) => {
        if (sendResponse) sendResponse({ ok: true, breakUntil });
      });
      return true;
    }

    if (message.type === 'OPEN_GUARDIAN_APPEAL') {
      // Call sidePanel.open synchronously before any await so Chrome's transient user gesture token is preserved
      void openGuardianSidePanel(sender?.tab?.id, sender?.tab?.windowId);
      handleOpenGuardianAppeal(
        {
          url: message.url,
          domain: message.domain,
          title: message.title,
          snippet: message.snippet,
          verdict: message.verdict,
          reason: message.reason,
        },
        {
          tabId: sender?.tab?.id,
          windowId: sender?.tab?.windowId,
        },
        { skipSidePanelOpen: true, autoTriggered: Boolean(message.autoTriggered) }
      ).then((appeal) => {
        if (sendResponse) sendResponse({ ok: true, appeal });
      });
      return true;
    }

    if (message.type === 'GUARDIAN_OVERRIDE_VERDICT' && message.domain) {
      applyGuardianOverrideInBackground({
        domain: message.domain,
        url: message.url,
        allow: Boolean(message.allow),
        durationMinutes: message.durationMinutes,
        reason: message.reason,
        scope: message.scope === 'url' ? 'url' : 'domain',
      }).then((result) => {
        if (sendResponse) sendResponse(result);
      });
      return true;
    }

    if (message.type === 'BLOCK_EVENT' && message.domain) {
      if (sender?.tab?.incognito) return;
      const current = blockEvents[message.domain] || 0;
      blockEvents[message.domain] = current + 1;
      if (chrome.storage) chrome.storage.local.set({ [STORAGE_KEYS.BLOCK_EVENTS]: blockEvents });
    }

    if (message.type === 'START_MANUAL_SESSION' && message.domain && message.duration) {
      sessionStarts[message.domain] = Date.now();
      // We'll use a temporary override for session limit for this domain
      // For simplicity, we'll just set the session start and let trackUsage handle it
      // if a rule exists. If no rule exists, we might need to store the target duration.
      if (chrome.storage) {
        chrome.storage.local.set({
          [STORAGE_KEYS.SESSION_STARTS]: sessionStarts,
          [`manual_session_${message.domain}`]: message.duration
        });
      }
    }

    if (message.type === 'REVOKE_TOKEN' && message.token) {
      fetch('https://accounts.google.com/o/oauth2/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: String(message.token) }).toString(),
      })
        .catch(() => {})
        .finally(() => {
          if (sendResponse) sendResponse();
        });
      return true;
    }

    if (message.type === 'SIDE_PANEL_OPENED') {
      isWindowFocused = true;
      getInitialTab().then(() => {
        startBadgeTicker();
      });
      registerOpenTabs();
    }

    if (message.type === 'RATING_ALERT_CLOSED') {
      isRatingAlertClosed = true;
      if (activeUrl) {
        handleWebstoreTabFocus(activeUrl);
      }
    }

    if (message.type === 'SIDE_PANEL_PING' || message.type === 'HEARTBEAT') {
      isWindowFocused = true;
      if (activeDomain) {
        startBadgeTicker();
      }
      trackUsage();
      if (message.type === 'SIDE_PANEL_PING') {
        flushUsage();
      }
    }

    if ((message.type === 'ONBOARDING_ADD_RULE' || message.type === 'ONBOARDING_UPDATE_WEBSITE') && message.domain) {
      dbService.getRules().then(async (rules) => {
        let quickBlocksRule = rules.find(r => r.id === 'quick-blocks');
        let quickLimitsRule = rules.find(r => r.id === 'quick-limits');

        if (!quickBlocksRule) {
          quickBlocksRule = {
            id: 'quick-blocks',
            name: chrome?.i18n?.getMessage('quickBlocksRule') || 'Quick Blocks',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { blockNow: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          await dbService.saveRule(quickBlocksRule);
        }

        if (!quickLimitsRule) {
          quickLimitsRule = {
            id: 'quick-limits',
            name: chrome?.i18n?.getMessage('quickLimitsRule') || 'Daily Limits',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { manualSessionTimer: true },
            behavior: { showOverlay: true },
            sharedPool: false
          };
          await dbService.saveRule(quickLimitsRule);
        }

        // Filter out domain from both first to prevent duplicates/conflicts
        quickBlocksRule.websites = quickBlocksRule.websites.filter((w: string) => w !== message.domain);
        quickLimitsRule.websites = quickLimitsRule.websites.filter((w: string) => w !== message.domain);

        // Determine target destination
        let targetType = message.targetType;
        if (!targetType && message.ruleType) {
          targetType = message.ruleType === 'Quick Blocks' ? 'blocked' : 'distracting';
        }

        if (targetType === 'blocked') {
          quickBlocksRule.websites.push(message.domain);
        } else if (targetType === 'distracting') {
          quickLimitsRule.websites.push(message.domain);
        }

        await dbService.saveRule(quickBlocksRule);
        await dbService.saveRule(quickLimitsRule);
        await updateBlockingRules();
        if (sendResponse) sendResponse({ success: true });
      });
      return true;
    }

    if (message.type === 'ONBOARDING_DONE') {
      const tabId = sender && sender.tab ? sender.tab.id : null;
      const windowId = sender && sender.tab ? sender.tab.windowId : null;

      // Close the onboarding tab
      if (tabId) {
        chrome.tabs.remove(tabId);
      }

      // Open side panel
      if (chrome.sidePanel && chrome.sidePanel.open) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const activeTab = tabs[0];
          if (activeTab && activeTab.id) {
            chrome.sidePanel.open({ tabId: activeTab.id }).catch((err) => {
              console.error("Failed to open side panel by tab ID:", err);
              if (windowId) {
                chrome.sidePanel.open({ windowId: windowId }).catch((e) => console.error(e));
              }
            });
          } else if (windowId) {
            chrome.sidePanel.open({ windowId: windowId }).catch((err) => {
              console.error("Failed to open side panel by window ID:", err);
            });
          }
        });
      }

      if (sendResponse) sendResponse({ success: true });
      return true;
    }

    if (message.type === 'CHALLENGE_PASSED' && message.domain) {
      // Unblock for 30 minutes after successful challenge [LOGIC-001]
      temporaryUnblocks[message.domain] = Date.now() + (30 * 60 * 1000);
      if (chrome.storage) {
        chrome.storage.local.set({ [STORAGE_KEYS.TEMPORARY_UNBLOCKS]: temporaryUnblocks });
      }
      updateBlockingRules().then(() => {
        if (sendResponse) sendResponse({ success: true });
      });
      return true; // Indicates async response
    }

    if (message.type === 'PASSWORD_PASSED' && (message.host || message.domain)) {
      const targetHost = (message.host || message.domain).trim().toLowerCase();
      const tabId = sender && sender.tab ? sender.tab.id : null;

      if (tabId && chrome.storage) {
        chrome.storage.local.get(['tabUnlockedHosts'], (result) => {
          const tabUnlockedHosts = result.tabUnlockedHosts || {};
          if (!tabUnlockedHosts[tabId]) {
            tabUnlockedHosts[tabId] = [];
          }
          if (!tabUnlockedHosts[tabId].includes(targetHost)) {
            tabUnlockedHosts[tabId].push(targetHost);
          }
          chrome.storage.local.set({ tabUnlockedHosts }, () => {
            updateBlockingRules().then(() => {
              if (sendResponse) sendResponse({ success: true });
            });
          });
        });
      } else {
        temporaryUnblocks[targetHost] = Date.now() + (30 * 60 * 1000);
        if (chrome.storage) {
          chrome.storage.local.set({ [STORAGE_KEYS.TEMPORARY_UNBLOCKS]: temporaryUnblocks });
        }
        updateBlockingRules().then(() => {
          if (sendResponse) sendResponse({ success: true });
        });
      }
      return true; // Indicates async response
    }

    if (message.type === 'CHECK_PASSWORD_UNLOCKED' && message.host) {
      const targetHost = message.host.trim().toLowerCase();
      const tabId = sender && sender.tab ? sender.tab.id : null;

      if (tabId && chrome.storage) {
        chrome.storage.local.get(['tabUnlockedHosts'], (result) => {
          const tabUnlockedHosts = result.tabUnlockedHosts || {};
          const hosts = tabUnlockedHosts[tabId] || [];
          const isUnlocked = hosts.some((unlockedHost: string) => {
            return isTargetHostUnlocked(unlockedHost, targetHost);
          });
          if (sendResponse) sendResponse({ unlocked: isUnlocked });
        });
      } else {
        if (sendResponse) sendResponse({ unlocked: false });
      }
      return true; // Indicates async response
    }

    if (message.type === 'NUDGE_DISMISSED' && message.domain) {
      // Suppress the nudge by temporarily unblocking it
      temporaryUnblocks[message.domain] = Date.now() + (30 * 60 * 1000);
      if (chrome.storage) {
        chrome.storage.local.set({ [STORAGE_KEYS.TEMPORARY_UNBLOCKS]: temporaryUnblocks });
      }
      updateBlockingRules().then(() => {
        if (sendResponse) sendResponse({ success: true });
      });
      return true;
    }
  });
}

async function flushUsage() {
  const domains = Object.keys(pendingUsage);
  if (domains.length === 0) return;

  const updates: { id: string, patches: Partial<TrackedSite> }[] = [];
  const sites = await dbService.getSites();
  const currentHour = new Date().getHours();

  for (const domain of domains) {
    const totalSeconds = Number(pendingUsage[domain]) || 0;
    if (totalSeconds < 1) continue; // Keep fractional seconds in buffer for next flush

    const integerSeconds = Math.floor(totalSeconds);

    let site = sites.find(s => s.domain === domain);

    if (!site) {
      // Create new site entry if it doesn't exist
      const newSite: TrackedSite = {
        id: Math.random().toString(36).substr(2, 9),
        domain: domain,
        icon: `https://www.google.com/s2/favicons?domain=${domain}&sz=64`,
        timeSpentToday: integerSeconds,
        dailyLimit: null,
        isPermanentlyBlocked: false,
        blockDuringFocusMode: true,
        blockingMethod: 'Standard',
        hourlyUsage: { [currentHour]: integerSeconds },
        lastVisited: Date.now()
      };
      await dbService.saveSite(newSite);
      pendingUsage[domain] = (Number(pendingUsage[domain]) || 0) - integerSeconds;
    } else {
      const hourlyUsage = { ...(site.hourlyUsage || {}) };
      hourlyUsage[currentHour] = (Number(hourlyUsage[currentHour]) || 0) + integerSeconds;

      updates.push({
        id: site.id,
        patches: {
          timeSpentToday: (Number(site.timeSpentToday) || 0) + integerSeconds,
          lastVisited: Date.now(),
          hourlyUsage
        }
      });
      pendingUsage[domain] = (Number(pendingUsage[domain]) || 0) - integerSeconds;
    }

    if (integerSeconds >= 2) {
      try {
        const endTime = Date.now();
        const startTime = endTime - (integerSeconds * 1000);
        const dateLocal = new Date();
        const pad = (num: number) => num.toString().padStart(2, '0');
        const dateString = `${dateLocal.getFullYear()}-${pad(dateLocal.getMonth() + 1)}-${pad(dateLocal.getDate())}`;

        await dbService.saveTimelineSegment({
          domain,
          startTime,
          endTime,
          date: dateString
        });
      } catch (err) {
        console.error('Failed to save timeline segment:', err);
      }
    }

    if (pendingUsage[domain] <= 0) {
      delete pendingUsage[domain];
    }
  }

  if (updates.length > 0) {
    await dbService.patchSites(updates);
  }

  if (chrome.storage) {
    // PERF-002: Persist tracking metadata when flushing to DB
    await chrome.storage.local.set({
      [STORAGE_KEYS.PENDING_USAGE]: pendingUsage,
      [STORAGE_KEYS.LAST_TRACKING_TIMESTAMP]: lastTrackingTimestamp,
      [STORAGE_KEYS.ACTIVE_DOMAIN]: activeDomain
    });
  }
}



async function cleanupSitesStore() {
  const sites = await dbService.getSites();
  const rules = await dbService.getRules();
  const ninetyDaysAgo = Date.now() - (90 * 24 * 60 * 60 * 1000);

  // Create a set of domains that are targeted by any active rule
  const lockedDomains = new Set<string>();
  rules.forEach(rule => {
    rule.websites.forEach(w => lockedDomains.add(w));
  });

  const toDelete = sites.filter(s => {
    // Never delete a site that has an active rule or is permanently blocked
    if (lockedDomains.has(s.domain) || s.isPermanentlyBlocked || s.dailyLimit) return false;

    const timeSpent = Number(s.timeSpentToday) || 0;
    const lastVisited = s.lastVisited || 0;
    // Cleanup if 0 usage today and last visited > 90 days ago
    return timeSpent === 0 && lastVisited < ninetyDaysAgo;
  });

  for (const site of toDelete) {
    await dbService.deleteSite(site.id);
  }
}

/**
 * Prunes expired or stale metadata from chrome.storage.local.
 * Prevents long-term performance degradation [DATA-002].
 */
async function pruneMetadata() {
  if (typeof chrome === 'undefined' || !chrome.storage) return;

  const now = Date.now();
  const sevenDaysAgo = now - (7 * 24 * 60 * 60 * 1000);

  // 1. Prune Cooldowns
  const newCooldowns: { [domain: string]: number } = {};
  Object.entries(cooldowns).forEach(([domain, expiry]) => {
    if (expiry > now) newCooldowns[domain] = expiry;
  });
  cooldowns = newCooldowns;

  // 2. Prune Block Events (Older than 7 days)
  // Note: blockEvents current structure only stores counts, not timestamps.
  // We'll reset counts if they are extremely high (> 1000) or periodically reset all non-active ones
  const newBlockEvents: { [domain: string]: number } = {};
  Object.entries(blockEvents).forEach(([domain, count]) => {
    if (count > 0 && count < 1000) newBlockEvents[domain] = count;
  });
  blockEvents = newBlockEvents;

  // 3. Prune Session Starts
  const newSessionStarts: { [domain: string]: number } = {};
  Object.entries(sessionStarts).forEach(([domain, start]) => {
    // Keep only sessions started in the last 24 hours
    if (start > (now - 86400000)) newSessionStarts[domain] = start;
  });
  sessionStarts = newSessionStarts;

  // 4. Prune Temporary Unblocks
  const newTemporaryUnblocks: { [domain: string]: number } = {};
  Object.entries(temporaryUnblocks).forEach(([domain, expiry]) => {
    if (expiry > now) newTemporaryUnblocks[domain] = expiry;
  });
  temporaryUnblocks = newTemporaryUnblocks;

  await chrome.storage.local.set({
    [STORAGE_KEYS.COOLDOWNS]: cooldowns,
    [STORAGE_KEYS.BLOCK_EVENTS]: blockEvents,
    [STORAGE_KEYS.SESSION_STARTS]: sessionStarts,
    [STORAGE_KEYS.TEMPORARY_UNBLOCKS]: temporaryUnblocks
  });
}

const lastPreBlockWarningTimes: { [domain: string]: number } = {};

function triggerPreBlockWarning(domain: string, tabId: number | null, secondsLeft: number) {
  if (!tabId || typeof chrome === 'undefined' || !chrome.tabs) return;
  const now = Date.now();
  const lastWarned = lastPreBlockWarningTimes[domain] || 0;
  // Send at most once every 10 minutes per domain to avoid spamming
  if (now - lastWarned > 10 * 60 * 1000) {
    lastPreBlockWarningTimes[domain] = now;
    void sendOverlayMessage(tabId, ['manualRules'], {
      type: 'PRE_BLOCK_WARNING',
      domain,
      secondsLeft: Math.round(secondsLeft),
    });
  }
}

function triggerGentleNudgeNotification(domain: string, ruleName: string) {
  if (typeof chrome === 'undefined' || !chrome.notifications) return;

  // Check if temporarily unblocked
  const isTemporarilyUnblocked = Object.entries(temporaryUnblocks).some(([uDomain, expiry]) =>
    expiry > Date.now() && isDomainMatch(uDomain, domain)
  );
  if (isTemporarilyUnblocked) return;

  const nowMs = Date.now();
  const lastNotified = lastGentleNudgeNotificationTimes[domain] || 0;

  // 30-minute default cooldown to prevent notification spam
  if (nowMs - lastNotified > 30 * 60 * 1000) {
    lastGentleNudgeNotificationTimes[domain] = nowMs;

    // Retrieve settings to respect the user's general notification preferences
    getCachedSettings().then(settings => {
      if (settings.notifications !== false) {
        chrome.notifications.create(`nudge-${domain}-${nowMs}`, {
          type: 'basic',
          iconUrl: '/icons/icon128.png',
          title: 'Gentle Nudge',
          message: `You reached your limit for "${ruleName}". Take a mindful breath.`
        });
      }
    }).catch(err => {
      console.error('Failed to get cached settings for gentle nudge:', err);
    });
  }
}

// Handle clicking on the Gentle Nudge notifications to temporarily unblock/suppress the nudge
if (typeof chrome !== 'undefined' && chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    if (notificationId.startsWith('nudge-')) {
      const parts = notificationId.split('-');
      if (parts.length >= 2) {
        const domain = parts[1];
        temporaryUnblocks[domain] = Date.now() + (30 * 60 * 1000);
        if (chrome.storage) {
          chrome.storage.local.set({ [STORAGE_KEYS.TEMPORARY_UNBLOCKS]: temporaryUnblocks });
        }
        updateBlockingRules();
      }
    }
  });
}

// Initial update
updateBlockingRules();
