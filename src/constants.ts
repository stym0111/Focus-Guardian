export const IS_EXTENSION = typeof chrome !== 'undefined' && 
  (!!chrome.runtime?.id || window.location.protocol === 'chrome-extension:');

/**
 * Returns true only for Chrome Web Store production builds (not unpacked dev/local builds).
 * Because manifest.json includes "key", dev builds share the production extension ID,
 * so chrome.runtime.id alone cannot distinguish dev from production.
 */
export const isProductionExtension = (): boolean => {
  const isDevBuild = typeof process !== 'undefined' && process.env.EXTENSION_DEV === 'true';
  if (isDevBuild) return false;
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.getManifest?.()?.update_url);
};

export const FEATURE_FLAGS = {
  ENABLE_RATING_TILE: false,
  ENABLE_FRIENDS_INVITE_BANNER: false,
  ENABLE_PREMIUM: false,
  ENABLE_USAGE_LIMITS: false,
};

export const DOMAINS = {
  BROWSER_PAGES: 'browser-pages',
};

export const ALARMS = {
  SYNC_SERVER: 'sync-server',
  USAGE_HEARTBEAT: 'usage-heartbeat',
  FOCUS_TIMER: 'focus-timer',
  GUARDIAN_PERIODIC_CHECK: 'guardian-periodic-check',
  GUARDIAN_SESSION_END: 'guardian-session-end',
};

export const STORAGE_KEYS = {
  SESSION_STARTS: 'sessionStarts',
  COOLDOWNS: 'cooldowns',
  BLOCK_EVENTS: 'blockEvents',
  IS_FOCUS_MODE_ON: 'isFocusModeOn',
  PENDING_USAGE: 'pendingUsage',
  ACTIVE_DOMAIN: 'activeDomain',
  LAST_TRACKING_TIMESTAMP: 'lastTrackingTimestamp',
  LAST_HISTORY_SAVE_DAY: 'lastHistorySaveDay',
  FOCUS_SESSION: 'focusSession',
  FOCUS_ALLOWED_SITES: 'focusAllowedSites',
  IS_BLOCK_ALL_EXCEPT_ENABLED: 'isBlockAllExceptEnabled',
  FOCUS_CLOSED_TABS: 'focusClosedTabs',
  TEMPORARY_UNBLOCKS: 'temporaryUnblocks',
  RULES: 'rules',
  SETTINGS: 'settings',
  BLOCKED_BY_OVERLAY: 'blockedByOverlay',
  WAKE_HOUR: 'wakeHour',
  SLEEP_HOUR: 'sleepHour',
  SELECTED_SOUND: 'selectedSound',
  IS_SOUND_ENABLED: 'isSoundEnabled',
  SOUND_VOLUME: 'soundVolume',
  IS_VOICE_ENABLED: 'isVoiceEnabled',
  VOICE_URI: 'voiceURI',
  GUARDIAN_SESSION: 'guardianSession',
  GUARDIAN_VERDICTS: 'guardianVerdicts',
  GUARDIAN_PENDING_APPEAL: 'guardianPendingAppeal',
  GUARDIAN_COMPLETED_PENDING: 'guardianCompletedPending',
  GUARDIAN_CHAT_HISTORY: 'guardianChatHistory',
  GUARDIAN_CHAT_THREADS: 'guardianChatThreads',
  GUARDIAN_ACTIVE_THREAD_ID: 'guardianActiveThreadId',
  AI_REMOTE_CONFIG: 'aiRemoteConfig',
  LOCAL_AI_DOWNLOAD_STATE: 'localAiDownloadState',
};

export const SESSION_STORAGE_KEYS = {
  GUARDIAN_PROMPT_DISMISSED: 'guardianPromptDismissed',
  GUARDIAN_ACTIVE_CARD_TAB_ID: 'guardianActiveCardTabId',
  GUARDIAN_CHAT_ACTIVE_TURN: 'guardianChatActiveTurn',
  GUARDIAN_CHAT_LAST_BG_ACTIVITY_AT: 'guardianChatLastBgActivityAt',
  ASK_EVERYTIME_TABS: 'askEveryTimeTabs',
  AI_RUNTIME_HEALTH: 'aiRuntimeHealth',
  AI1_OUTAGE_NOTIFIED_SESSION: 'ai1OutageNotifiedSession',
};

export const INITIAL_SITES = [
  { id: '1', domain: 'youtube.com', category: 'Entertainment', timeSpentToday: 0, lastVisited: Date.now(), icon: 'https://www.google.com/s2/favicons?domain=youtube.com&sz=128', isPermanentlyBlocked: false, blockDuringFocusMode: true, dailyLimit: null },
  { id: '2', domain: 'twitter.com', category: 'Social', timeSpentToday: 0, lastVisited: Date.now(), icon: 'https://www.google.com/s2/favicons?domain=twitter.com&sz=128', isPermanentlyBlocked: false, blockDuringFocusMode: true, dailyLimit: null },
  { id: '3', domain: 'facebook.com', category: 'Social', timeSpentToday: 0, lastVisited: Date.now(), icon: 'https://www.google.com/s2/favicons?domain=facebook.com&sz=128', isPermanentlyBlocked: false, blockDuringFocusMode: true, dailyLimit: null },
  { id: '4', domain: 'instagram.com', category: 'Social', timeSpentToday: 0, lastVisited: Date.now(), icon: 'https://www.google.com/s2/favicons?domain=instagram.com&sz=128', isPermanentlyBlocked: false, blockDuringFocusMode: true, dailyLimit: null },
  { id: '5', domain: 'chromewebstore.google.com', category: 'Social', timeSpentToday: 0, lastVisited: Date.now(), icon: 'https://www.google.com/s2/favicons?domain=chromewebstore.google.com&sz=128', isPermanentlyBlocked: false, blockDuringFocusMode: true, dailyLimit: null },
];

export const ADULT_DOMAINS = [
  'porn', 'xvideos', 'xnxx', 'phub', 'nudity', 'gambling', 'casino', 'betting'
];
