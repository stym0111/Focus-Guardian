import type { CustomSound, FocusSession, Settings, UserProfile } from '../types';
import type { CloudModelMetadata, OnDeviceStatus } from '../ai/types';
import {
  getSupportedCloudModels,
  normalizeCloudModel,
  normalizeInferencePreference,
} from '../ai/config';
import { normalizeThemePreference } from '../lib/theme';
import { SUPPORTED_LANGUAGES } from '../lib/languages';

export type SettingCategoryId =
  | 'guardian-ai'
  | 'general'
  | 'protection'
  | 'deep-work'
  | 'audio'
  | 'account'
  | 'data';

export type SettingAIPolicy = 'direct' | 'turn_off_only' | 'user_only';

export interface SettingsRuntimeSnapshot {
  settings: Settings | null;
  focusSession?: FocusSession | null;
  breakDuration?: number;
  language?: string;
  supportedCloudModels?: CloudModelMetadata[];
  customSounds?: Array<Pick<CustomSound, 'id' | 'name'>>;
  user?: { uid: string; email?: string | null; displayName?: string | null } | null;
  userProfile?: UserProfile | null;
  isIncognitoAllowed?: boolean;
  isAdminInstalled?: boolean;
  onDeviceStatus?: OnDeviceStatus;
}

export interface SettingCatalogEntry {
  id: string;
  category: SettingCategoryId;
  title: string;
  description: string;
  keywords: string[];
  aliases: string[];
  stacked?: boolean;
  aiPolicy: SettingAIPolicy;
  aiPolicySummary: string;
  getAllowedValues: (snapshot: SettingsRuntimeSnapshot) => string;
  getCurrentValue: (snapshot: SettingsRuntimeSnapshot) => unknown;
}

export type SettingExecutionBehavior =
  | 'AI_CAN_UPDATE_DIRECTLY'
  | 'AI_CAN_TURN_OFF_ONLY_ELSE_RENDER_WIDGET'
  | 'EXTENSION_WILL_RENDER_WIDGET';

export interface SettingSearchResultItem {
  id: string;
  category: SettingCategoryId;
  title: string;
  description: string;
  aiPolicy: SettingAIPolicy;
  canAiChangeDirectly: boolean | 'turn_off_only';
  willRenderWidgetInstead: boolean | 'when_turning_on_or_editing';
  executionBehavior: SettingExecutionBehavior;
  aiPolicySummary: string;
  allowedValues: string;
  currentValue: unknown;
}

export const SETTINGS_CATEGORY_ORDER: SettingCategoryId[] = [
  'guardian-ai',
  'general',
  'protection',
  'deep-work',
  'audio',
  'account',
  'data',
];

export const SETTINGS_CATALOG: SettingCatalogEntry[] = [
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
      'stayincontrol',
    ],
    aliases: ['stayincontrol', 'stay_in_control'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(stayInControl).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.stayInControl),
  },
  {
    id: 'ai-inference-mode',
    category: 'guardian-ai',
    title: 'AI Model Preference',
    description:
      'Choose whether AI runs on your device first (private, works offline) or in the cloud, or strictly on-device. Also shows on-device Gemini Nano availability and download action.',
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
      'aiinferencemode',
      'download nano',
      'privacy',
    ],
    aliases: ['aiinferencemode', 'ai_inference_mode', 'inference', 'gemini-nano', 'nano'],
    aiPolicy: 'direct',
    aiPolicySummary:
      'AI can directly change aiInferenceMode via update_settings. Downloading Gemini Nano requires user click, so render widget if user wants to download Nano.',
    getAllowedValues: () =>
      'prefer_on_device (On-Device First) | prefer_in_cloud (Cloud First) | only_on_device (On-Device Only)',
    getCurrentValue: (s) => ({
      aiInferenceMode: normalizeInferencePreference(s.settings?.aiInferenceMode),
      onDeviceNanoStatus: s.onDeviceStatus ?? 'unknown',
    }),
  },
  {
    id: 'ai-cloud-model',
    category: 'guardian-ai',
    title: 'Cloud Gemini Model',
    description:
      'Select which cloud Gemini model Firebase AI Logic uses for cloud inference and fallback. Flash-Lite minimizes token latency and quota usage.',
    keywords: [
      'cloud',
      'gemini',
      'flash',
      'lite',
      'hydrogen',
      'model',
      'firebase',
      'quota',
      'speed',
      'aicloudmodel',
    ],
    aliases: ['aicloudmodel', 'ai_cloud_model', 'cloudmodel', 'cloud_model'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only setting. AI MUST NOT change this directly; call render_setting_widget(["ai-cloud-model"]) so user can choose.',
    getAllowedValues: (s) => {
      const models = s.supportedCloudModels?.length
        ? s.supportedCloudModels
        : getSupportedCloudModels();
      return models.map((m) => `${m.id} (${m.label})`).join(' | ');
    },
    getCurrentValue: (s) => normalizeCloudModel(s.settings?.aiCloudModel),
  },

  // --- GENERAL & LANGUAGE ---
  {
    id: 'appearance-theme',
    category: 'general',
    title: 'Theme',
    description: 'Choose Dark (default), Light, or match your system appearance.',
    keywords: ['theme', 'dark', 'light', 'system', 'appearance', 'color', 'mode'],
    aliases: ['theme', 'darkmode', 'lightmode'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly change theme via update_settings(theme).',
    getAllowedValues: () => 'dark | light | system',
    getCurrentValue: (s) => normalizeThemePreference(s.settings?.theme),
  },
  {
    id: 'app-language',
    category: 'general',
    title: 'App Language',
    description: 'Choose the display language for the extension interface.',
    keywords: [
      'language',
      'locale',
      'translation',
      'english',
      'hindi',
      'spanish',
      'french',
      'german',
      'japanese',
      'korean',
      'ui',
    ],
    aliases: ['language', 'applanguage', 'locale'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly change language via update_settings(language).',
    getAllowedValues: () =>
      SUPPORTED_LANGUAGES.map((l) => `${l.code} (${l.label})`).join(' | '),
    getCurrentValue: (s) => {
      const code = s.language || 'en';
      const match = SUPPORTED_LANGUAGES.find((l) => l.code === code);
      return match ? `${match.code} (${match.label})` : code;
    },
  },
  {
    id: 'active-hours',
    category: 'general',
    title: 'Active Day Window',
    description: 'Define your typical wake and sleep hours used to frame hourly usage charts.',
    keywords: [
      'wake',
      'sleep',
      'hours',
      'schedule',
      'day',
      'timeline',
      'chart',
      'morning',
      'night',
      'wakehour',
      'sleephour',
      'active hours',
    ],
    aliases: ['wakehour', 'sleephour', 'activehours', 'wake_hour', 'sleep_hour'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly change wakeHour and/or sleepHour via update_settings.',
    getAllowedValues: () => 'wakeHour: integer 0-23 | sleepHour: integer 0-23',
    getCurrentValue: (s) => ({
      wakeHour: s.settings?.wakeHour ?? 8,
      sleepHour: s.settings?.sleepHour ?? 22,
    }),
  },

  // --- PROTECTION & BLOCKING ---
  {
    id: 'strict-mode',
    category: 'protection',
    title: 'Strict Mode',
    description:
      'Locks active limits and blocks changes while a focus session or block rule is running.',
    keywords: [
      'strict',
      'lock',
      'discipline',
      'hardcore',
      'limits',
      'bypass',
      'countdown',
      'strictmode',
    ],
    aliases: ['strictmode', 'strict_mode'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(strictMode).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.strictMode),
  },
  {
    id: 'safe-search',
    category: 'protection',
    title: 'Safe Search',
    description: 'Enforce SafeSearch filtering across supported search engines.',
    keywords: ['safe', 'search', 'filter', 'adult', 'explicit', 'google', 'bing', 'safesearch'],
    aliases: ['safesearch', 'safe_search'],
    aiPolicy: 'turn_off_only',
    aiPolicySummary:
      'AI can turn OFF (safeSearch=false) directly, but CANNOT turn ON. Render widget via render_setting_widget(["safe-search"]) to turn ON.',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.safeSearch),
  },
  {
    id: 'limit-notifications',
    category: 'protection',
    title: 'Limit Notifications',
    description: 'Show browser notifications when a website approaches or reaches its limit.',
    keywords: ['notifications', 'alerts', 'warnings', 'reminders', 'chrome'],
    aliases: ['notifications', 'alerts'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(notifications).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => s.settings?.notifications !== false,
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
      'grayscalemode',
    ],
    aliases: ['grayscalemode', 'grayscale_mode', 'greyscale'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(grayscaleMode).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.grayscaleMode),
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
      'askeverytime',
    ],
    aliases: ['askeverytime', 'ask_every_time', 'ask-every-time'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(askEveryTime).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => s.settings?.askEveryTime !== false,
  },
  {
    id: 'allow-incognito',
    category: 'protection',
    title: 'Allow in Incognito Mode',
    description:
      'Allow blocking, focus timers, and Guardian AI in Incognito windows via Chrome extension settings without logging website usage stats.',
    keywords: [
      'incognito',
      'private',
      'privacy',
      'allow in incognito',
      'usage stats',
      'tracking',
      'extension',
      'chrome extensions',
    ],
    aliases: ['incognito', 'allowincognito'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only browser permission. AI cannot toggle Chrome incognito access; call render_setting_widget(["allow-incognito"]) so user can open Chrome extension settings.',
    getAllowedValues: () => 'Configured in chrome://extensions (Allowed | Disabled)',
    getCurrentValue: (s) =>
      typeof s.isIncognitoAllowed === 'boolean'
        ? s.isIncognitoAllowed
          ? 'Allowed'
          : 'Disabled'
        : 'Check in Chrome extension settings',
  },
  {
    id: 'uninstall-protection',
    category: 'protection',
    title: 'Uninstall Protection',
    description: 'Prevent impulsive removal of the extension using browser policy setup.',
    keywords: ['uninstall', 'remove', 'protection', 'policy', 'admin', 'lock', 'tamper'],
    aliases: ['uninstallprotection', 'uninstall_protection'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only browser policy setup. Call render_setting_widget(["uninstall-protection"]) so user can open setup.',
    getAllowedValues: () => 'Configured via browser enterprise/admin policy setup',
    getCurrentValue: (s) => (s.isAdminInstalled ? 'Active' : 'Not configured'),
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
      'longbreakduration',
      'longbreakinterval',
    ],
    aliases: [
      'pomodoro',
      'durations',
      'workduration',
      'shortbreak',
      'longbreak',
      'longbreakduration',
      'longbreakinterval',
    ],
    stacked: true,
    aiPolicy: 'direct',
    aiPolicySummary:
      'AI can directly update workMinutes, shortBreakMinutes, longBreakMinutes, and longBreakInterval via update_settings.',
    getAllowedValues: () =>
      'workMinutes: integer 1-720 | shortBreakMinutes: integer 1-720 | longBreakMinutes: integer 1-720 | longBreakInterval: integer 1-20',
    getCurrentValue: (s) => ({
      workMinutes: Math.max(1, Math.round((s.focusSession?.duration || 25 * 60) / 60)),
      shortBreakMinutes: Math.max(
        1,
        Math.round((s.settings?.shortBreakDuration ?? s.breakDuration ?? 5 * 60) / 60)
      ),
      longBreakMinutes: Math.max(1, Math.round((s.settings?.longBreakDuration ?? 15 * 60) / 60)),
      longBreakInterval: s.settings?.longBreakInterval ?? 4,
    }),
  },
  {
    id: 'auto-start-breaks',
    category: 'deep-work',
    title: 'Auto-Start Break After Focus',
    description: 'Automatically begin the break countdown when a focus session finishes.',
    keywords: ['auto', 'break', 'pomodoro', 'transition', 'focus', 'autostartbreaks'],
    aliases: ['autostartbreaks', 'auto_start_breaks'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(autoStartBreaks).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.autoStartBreaks),
  },
  {
    id: 'auto-start-focus',
    category: 'deep-work',
    title: 'Auto-Start Focus After Break',
    description: 'Automatically start the next deep work session once your break ends.',
    keywords: ['auto', 'focus', 'pomodoro', 'next session', 'break', 'autostartfocus'],
    aliases: ['autostartfocus', 'auto_start_focus'],
    aiPolicy: 'direct',
    aiPolicySummary: 'AI can directly turn ON or OFF via update_settings(autoStartFocus).',
    getAllowedValues: () => 'boolean (true = ON, false = OFF)',
    getCurrentValue: (s) => Boolean(s.settings?.autoStartFocus),
  },
  {
    id: 'focus-allowlist',
    category: 'deep-work',
    title: 'Block All Sites Except Allowlist',
    description:
      'During active focus sessions, block every website except the listed allowed domains.',
    keywords: [
      'block all',
      'allowlist',
      'whitelist',
      'exceptions',
      'domains',
      'deep work',
      'focus mode',
      'isblockallexceptenabled',
      'focusallowedsites',
    ],
    aliases: ['allowlist', 'whitelist', 'isblockallexceptenabled', 'focusallowedsites'],
    stacked: true,
    aiPolicy: 'turn_off_only',
    aiPolicySummary:
      'AI can turn OFF (isBlockAllExceptEnabled=false) directly, but CANNOT turn ON or edit allowed domains. Render widget via render_setting_widget(["focus-allowlist"]) to turn ON or edit domains.',
    getAllowedValues: () =>
      'enabled: boolean (true/false) | focusAllowedSites: list of allowed domains (edited by user)',
    getCurrentValue: (s) => ({
      enabled: Boolean(s.settings?.isBlockAllExceptEnabled),
      allowedDomains: s.settings?.focusAllowedSites ?? [],
    }),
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
      'issoundenabled',
      'selectedsound',
      'soundvolume',
    ],
    aliases: ['soundscape', 'sound', 'issoundenabled', 'selectedsound', 'soundvolume'],
    stacked: true,
    aiPolicy: 'turn_off_only',
    aiPolicySummary:
      'AI can turn OFF (isSoundEnabled=false) and adjust volume/track when not enabling, but CANNOT turn ON or upload/delete custom audio. Render widget via render_setting_widget(["focus-soundscape"]) to turn ON or upload.',
    getAllowedValues: (s) => {
      const builtIn = ['rain', 'fire', 'breeze'];
      const custom = (s.customSounds || []).map((c) => `${c.id} (${c.name})`);
      return `isSoundEnabled: boolean | selectedSound: ${[...builtIn, ...custom].join(', ')} | soundVolume: 0 to 1`;
    },
    getCurrentValue: (s) => ({
      enabled: Boolean(s.settings?.isSoundEnabled),
      selectedSound: s.settings?.selectedSound || 'rain',
      soundVolumePercent: Math.round((s.settings?.soundVolume ?? 0.5) * 100),
    }),
  },
  {
    id: 'voice-announcements',
    category: 'audio',
    title: 'Voice Announcements',
    description:
      'Speak timer start, break, and completion milestones using system text-to-speech.',
    keywords: [
      'voice',
      'tts',
      'speech',
      'announcements',
      'speak',
      'volume',
      'narrator',
      'isvoiceenabled',
      'voiceuri',
      'voicevolume',
    ],
    aliases: ['voice', 'tts', 'isvoiceenabled', 'voiceuri', 'voicevolume'],
    stacked: true,
    aiPolicy: 'turn_off_only',
    aiPolicySummary:
      'AI can turn OFF (isVoiceEnabled=false) and adjust voiceVolume, but CANNOT turn ON. Render widget via render_setting_widget(["voice-announcements"]) to turn ON or pick system voice.',
    getAllowedValues: () =>
      'isVoiceEnabled: boolean | voiceURI: system voice ID | voiceVolume: 0 to 1',
    getCurrentValue: (s) => ({
      enabled: s.settings?.isVoiceEnabled !== false,
      voiceURI: s.settings?.voiceURI || 'Default System Voice',
      voiceVolumePercent: Math.round((s.settings?.voiceVolume ?? 0.8) * 100),
    }),
  },

  // --- ACCOUNT & PRIVACY ---
  {
    id: 'google-account',
    category: 'account',
    title: 'Connected Account',
    description: 'Sign in with Google to sync your profile, use Cloud Gemini, and connect with friends.',
    keywords: ['account', 'google', 'sign in', 'sign out', 'login', 'logout', 'profile', 'auth'],
    aliases: ['account', 'signin', 'signout', 'login', 'logout', 'google'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only auth flow. Call render_setting_widget(["google-account"]) so user can sign in or sign out.',
    getAllowedValues: () => 'Sign in with Google | Sign out',
    getCurrentValue: (s) =>
      s.user
        ? {
            signedIn: true,
            displayName: s.user.displayName || null,
            email: s.user.email || null,
          }
        : { signedIn: false },
  },
  {
    id: 'leaderboard-visibility',
    category: 'account',
    title: 'Public Friend Leaderboard',
    description: 'Allow accepted friends to see your daily focus minutes on the leaderboard.',
    keywords: [
      'privacy',
      'private',
      'public',
      'friends',
      'leaderboard',
      'sharing',
      'visibility',
    ],
    aliases: ['leaderboard', 'friendleaderboard', 'ispublic'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only privacy setting. Call render_setting_widget(["leaderboard-visibility"]) so user can toggle it.',
    getAllowedValues: () => 'boolean (requires Google sign-in)',
    getCurrentValue: (s) =>
      s.user
        ? Boolean(s.userProfile?.sharingPreferences?.isPublic ?? true)
        : 'Sign in required',
  },
  {
    id: 'share-top-site',
    category: 'account',
    title: 'Share Top Site With Friends',
    description:
      'Include your most-visited non-adult domain alongside your daily focus summary.',
    keywords: ['share', 'top site', 'domain', 'friends', 'privacy', 'leaderboard'],
    aliases: ['sharetopsite', 'share_top_site'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only privacy setting. Call render_setting_widget(["share-top-site"]) so user can toggle it.',
    getAllowedValues: () => 'boolean (requires Google sign-in)',
    getCurrentValue: (s) =>
      s.user
        ? Boolean(s.userProfile?.sharingPreferences?.shareTopSite ?? true)
        : 'Sign in required',
  },

  // --- DATA & BACKUP ---
  {
    id: 'export-data',
    category: 'data',
    title: 'Export All Data',
    description:
      'Download a JSON backup containing your tracked websites and current preferences.',
    keywords: ['export', 'backup', 'download', 'json', 'data', 'save'],
    aliases: ['export', 'backup', 'exportdata'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only action. Call render_setting_widget(["export-data"]) so user can click Export JSON.',
    getAllowedValues: () => 'Action button (downloads JSON backup)',
    getCurrentValue: () => 'Ready to export',
  },
  {
    id: 'reset-all-data',
    category: 'data',
    title: 'Reset All Data',
    description:
      'Permanently erase local usage stats, blocking rules, custom sounds, and settings.',
    keywords: [
      'reset',
      'delete',
      'clear',
      'wipe',
      'factory',
      'erase',
      'danger',
      'data',
      'app data',
      'all data',
      'local data',
    ],
    aliases: ['reset', 'resetdata', 'factoryreset', 'wipe', 'deletealldata', 'deletedata'],
    aiPolicy: 'user_only',
    aiPolicySummary:
      'User-only destructive action. NEVER perform directly; call render_setting_widget(["reset-all-data"]) so user can click and confirm.',
    getAllowedValues: () => 'Destructive action button (requires confirmation modal)',
    getCurrentValue: () => 'Local data intact',
  },
];

const CATALOG_BY_ID = new Map<string, SettingCatalogEntry>(
  SETTINGS_CATALOG.map((entry) => [entry.id, entry])
);

const ALIAS_TO_ID = new Map<string, string>();
for (const entry of SETTINGS_CATALOG) {
  ALIAS_TO_ID.set(entry.id.toLowerCase(), entry.id);
  ALIAS_TO_ID.set(entry.id.toLowerCase().replace(/-/g, ''), entry.id);
  ALIAS_TO_ID.set(entry.title.toLowerCase(), entry.id);
  for (const alias of entry.aliases) {
    ALIAS_TO_ID.set(alias.toLowerCase(), entry.id);
    ALIAS_TO_ID.set(alias.toLowerCase().replace(/[^a-z0-9]/g, ''), entry.id);
  }
}

export function getSettingEntry(id: string): SettingCatalogEntry | undefined {
  return CATALOG_BY_ID.get(id);
}

export function resolveSettingId(input: string): string | null {
  const raw = (input || '').trim().toLowerCase();
  if (!raw) return null;
  if (ALIAS_TO_ID.has(raw)) return ALIAS_TO_ID.get(raw)!;
  const compact = raw.replace(/[^a-z0-9]/g, '');
  if (ALIAS_TO_ID.has(compact)) return ALIAS_TO_ID.get(compact)!;

  // Fallback partial match on id, title, or keywords
  const byTitle = SETTINGS_CATALOG.find(
    (entry) =>
      entry.title.toLowerCase().includes(raw) ||
      entry.keywords.some((k) => k.toLowerCase() === raw)
  );
  return byTitle ? byTitle.id : null;
}

const SEARCH_STOPWORDS = new Set([
  'i',
  'me',
  'my',
  'we',
  'you',
  'your',
  'it',
  'this',
  'that',
  'the',
  'a',
  'an',
  'to',
  'for',
  'of',
  'in',
  'on',
  'off',
  'is',
  'are',
  'can',
  'could',
  'would',
  'want',
  'need',
  'please',
  'show',
  'open',
  'view',
  'see',
  'render',
  'widget',
  'change',
  'update',
  'set',
  'modify',
  'adjust',
  'switch',
  'enable',
  'disable',
  'turn',
  'toggle',
  'extension',
  'setting',
  'settings',
  'preference',
  'preferences',
  'option',
  'options',
  'config',
  'configure',
  'all',
  'what',
  'which',
  'how',
  'who',
  'where',
  'when',
  'why',
  'do',
  'does',
  'did',
  'will',
  'would',
  'should',
  'able',
  'list',
  'tell',
  'about',
  'explain',
  'available',
  'support',
  'supported',
  'possible',
]);

export function searchSettingsCatalog(
  query: string,
  snapshot: SettingsRuntimeSnapshot,
  category?: string
): SettingSearchResultItem[] {
  const cleanedCategory = (category || '').trim().toLowerCase();
  const pool =
    cleanedCategory && cleanedCategory !== 'all'
      ? SETTINGS_CATALOG.filter((e) => e.category === cleanedCategory)
      : SETTINGS_CATALOG;

  const normalizedRaw = (query || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalizedRaw || normalizedRaw === 'all' || normalizedRaw === 'settings' || normalizedRaw === 'setting') {
    return pool.map((entry) => toSearchResultItem(entry, snapshot));
  }

  const rawTokens = normalizedRaw.split(/\s+/).filter(Boolean);
  const meaningfulTokens = rawTokens.filter((tok) => !SEARCH_STOPWORDS.has(tok));
  if (meaningfulTokens.length === 0) {
    return pool.map((entry) => toSearchResultItem(entry, snapshot));
  }

  const cleanedMeaningful = meaningfulTokens.join(' ');
  const scored: Array<{ entry: SettingCatalogEntry; score: number }> = [];

  for (const entry of pool) {
    const titleLower = entry.title.toLowerCase();
    const idLower = entry.id.toLowerCase();
    const descLower = entry.description.toLowerCase();
    const keywordsLower = entry.keywords.join(' ').toLowerCase();
    const aliasesLower = entry.aliases.join(' ').toLowerCase();
    const allowedLower = entry.getAllowedValues(snapshot).toLowerCase();
    const haystack = `${idLower} ${titleLower} ${descLower} ${keywordsLower} ${aliasesLower} ${allowedLower} ${entry.category}`;

    if (meaningfulTokens.every((tok) => haystack.includes(tok))) {
      let score = 2;
      if (idLower === cleanedMeaningful || aliasesLower.includes(cleanedMeaningful)) score += 14;
      if (titleLower.includes(cleanedMeaningful)) score += 10;
      for (const tok of meaningfulTokens) {
        if (titleLower.includes(tok)) score += 6;
        if (idLower.includes(tok)) score += 4;
        if (keywordsLower.includes(tok)) score += 3;
      }
      if (entry.keywords.some((k) => k.toLowerCase() === cleanedMeaningful)) score += 6;
      scored.push({ entry, score });
    }
  }

  // Fallback: if strict AND matching found nothing, match any meaningful token ranked by score
  if (scored.length === 0) {
    for (const entry of pool) {
      const titleLower = entry.title.toLowerCase();
      const idLower = entry.id.toLowerCase();
      const keywordsLower = entry.keywords.join(' ').toLowerCase();
      const aliasesLower = entry.aliases.join(' ').toLowerCase();
      const descLower = entry.description.toLowerCase();
      let score = 0;
      for (const tok of meaningfulTokens) {
        if (titleLower.includes(tok)) score += 6;
        else if (idLower.includes(tok) || aliasesLower.includes(tok)) score += 5;
        else if (keywordsLower.includes(tok)) score += 3;
        else if (descLower.includes(tok)) score += 1;
      }
      if (score > 0) {
        scored.push({ entry, score });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map(({ entry }) => toSearchResultItem(entry, snapshot));
}

function toSearchResultItem(
  entry: SettingCatalogEntry,
  snapshot: SettingsRuntimeSnapshot
): SettingSearchResultItem {
  const canAiChangeDirectly =
    entry.aiPolicy === 'direct'
      ? true
      : entry.aiPolicy === 'turn_off_only'
      ? 'turn_off_only'
      : false;
  const willRenderWidgetInstead =
    entry.aiPolicy === 'direct'
      ? false
      : entry.aiPolicy === 'turn_off_only'
      ? 'when_turning_on_or_editing'
      : true;
  const executionBehavior: SettingExecutionBehavior =
    entry.aiPolicy === 'direct'
      ? 'AI_CAN_UPDATE_DIRECTLY'
      : entry.aiPolicy === 'turn_off_only'
      ? 'AI_CAN_TURN_OFF_ONLY_ELSE_RENDER_WIDGET'
      : 'EXTENSION_WILL_RENDER_WIDGET';

  return {
    id: entry.id,
    category: entry.category,
    title: entry.title,
    description: entry.description,
    aiPolicy: entry.aiPolicy,
    canAiChangeDirectly,
    willRenderWidgetInstead,
    executionBehavior,
    aiPolicySummary: entry.aiPolicySummary,
    allowedValues: entry.getAllowedValues(snapshot),
    currentValue: entry.getCurrentValue(snapshot),
  };
}
