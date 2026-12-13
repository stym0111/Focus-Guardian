import { Schema } from 'firebase/ai';
import type { Settings } from '../../../types';
import {
  getSupportedCloudModels,
  normalizeCloudModel,
  normalizeInferencePreference,
} from '../../config';
import { resolveLanguageCode, SUPPORTED_LANGUAGES } from '../../../lib/languages';
import { normalizeThemePreference } from '../../../lib/theme';
import {
  getSettingEntry,
  resolveSettingId,
  searchSettingsCatalog,
  SETTINGS_CATALOG,
  type SettingsRuntimeSnapshot,
} from '../../../settings/catalog';
import type { GuardianToolEnv, GuardianToolSpec } from '../types';

const VALID_INFERENCE_MODES = new Set([
  'prefer_on_device',
  'prefer_in_cloud',
  'only_on_device',
]);
const VALID_THEMES = new Set(['light', 'dark', 'system']);

function parseLooseBoolean(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === 'on' || s === 'enable' || s === 'enabled' || s === 'yes' || s === '1') {
      return true;
    }
    if (s === 'false' || s === 'off' || s === 'disable' || s === 'disabled' || s === 'no' || s === '0') {
      return false;
    }
  }
  if (typeof val === 'number') {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  return null;
}

function parseMaybeJsonValue(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

function mapSettingIdAndValueToRaw(
  raw: Record<string, any>
): { mappedRaw: Record<string, any>; missingValueForId?: string; userOnlyWidgetId?: string } {
  if (typeof raw.settingId !== 'string' || !raw.settingId.trim()) {
    return { mappedRaw: raw };
  }

  const rawId = raw.settingId.trim();
  const compactId = rawId.toLowerCase().replace(/[^a-z0-9]/g, '');
  const resolvedId = resolveSettingId(rawId);
  const parsedVal = parseMaybeJsonValue(raw.value);
  const mapped: Record<string, any> = { ...raw };

  // Handle sub-field names passed directly as settingId
  if (compactId === 'wakehour' && parsedVal !== undefined) {
    mapped.wakeHour = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'sleephour' && parsedVal !== undefined) {
    mapped.sleepHour = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'workminutes' && parsedVal !== undefined) {
    mapped.workMinutes = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'shortbreakminutes' && parsedVal !== undefined) {
    mapped.shortBreakMinutes = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'longbreakminutes' && parsedVal !== undefined) {
    mapped.longBreakMinutes = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'longbreakinterval' && parsedVal !== undefined) {
    mapped.longBreakInterval = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'soundvolume' && parsedVal !== undefined) {
    mapped.soundVolume = Number(parsedVal);
    return { mappedRaw: mapped };
  }
  if (compactId === 'voicevolume' && parsedVal !== undefined) {
    mapped.voiceVolume = Number(parsedVal);
    return { mappedRaw: mapped };
  }

  if (!resolvedId) {
    return { mappedRaw: mapped };
  }

  const entry = getSettingEntry(resolvedId);
  if (entry?.aiPolicy === 'user_only') {
    return { mappedRaw: mapped, userOnlyWidgetId: entry.id };
  }

  if (parsedVal === undefined || parsedVal === null || parsedVal === '') {
    if (entry?.aiPolicy === 'turn_off_only') {
      return { mappedRaw: mapped, userOnlyWidgetId: entry.id };
    }
    return { mappedRaw: mapped, missingValueForId: resolvedId };
  }

  switch (resolvedId) {
    case 'stay-in-control': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.stayInControl = b;
      break;
    }
    case 'strict-mode': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.strictMode = b;
      break;
    }
    case 'ask-everytime': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.askEveryTime = b;
      break;
    }
    case 'grayscale-mode': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.grayscaleMode = b;
      break;
    }
    case 'limit-notifications': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.notifications = b;
      break;
    }
    case 'auto-start-breaks': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.autoStartBreaks = b;
      break;
    }
    case 'auto-start-focus': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.autoStartFocus = b;
      break;
    }
    case 'safe-search': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.safeSearch = b;
      else return { mappedRaw: mapped, userOnlyWidgetId: 'safe-search' };
      break;
    }
    case 'focus-soundscape': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) {
        mapped.isSoundEnabled = b;
      } else if (typeof parsedVal === 'object' && parsedVal !== null) {
        Object.assign(mapped, parsedVal);
      } else if (typeof parsedVal === 'string') {
        if (parsedVal.toLowerCase().includes('upload')) {
          return { mappedRaw: mapped, userOnlyWidgetId: 'focus-soundscape' };
        }
        mapped.selectedSound = parsedVal;
      }
      break;
    }
    case 'voice-announcements': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.isVoiceEnabled = b;
      else if (typeof parsedVal === 'object' && parsedVal !== null) Object.assign(mapped, parsedVal);
      break;
    }
    case 'focus-allowlist': {
      const b = parseLooseBoolean(parsedVal);
      if (b !== null) mapped.isBlockAllExceptEnabled = b;
      else return { mappedRaw: mapped, userOnlyWidgetId: 'focus-allowlist' };
      break;
    }
    case 'appearance-theme':
      mapped.theme = String(parsedVal);
      break;
    case 'app-language':
      mapped.language = String(parsedVal);
      break;
    case 'ai-inference-mode':
      if (String(parsedVal).toLowerCase().includes('download')) {
        return { mappedRaw: mapped, userOnlyWidgetId: 'ai-inference-mode' };
      }
      mapped.aiInferenceMode = String(parsedVal);
      break;
    case 'active-hours':
      if (typeof parsedVal === 'object' && parsedVal !== null) {
        Object.assign(mapped, parsedVal);
      }
      break;
    case 'pomodoro-durations':
      if (typeof parsedVal === 'object' && parsedVal !== null) {
        Object.assign(mapped, parsedVal);
      }
      break;
  }

  return { mappedRaw: mapped };
}

function buildRuntimeSnapshot(env: GuardianToolEnv): SettingsRuntimeSnapshot {
  return {
    settings: env.settings,
    focusSession: env.focusSession,
    breakDuration: env.breakDuration,
    language: env.language || 'en',
    supportedCloudModels: getSupportedCloudModels(),
    customSounds: env.customSounds,
    user: env.user,
    userProfile: env.userProfile,
    isIncognitoAllowed: env.isIncognitoAllowed,
    isAdminInstalled: env.isAdminInstalled,
    onDeviceStatus: env.onDeviceStatus,
  };
}

function buildPublicSettingsView(env: GuardianToolEnv) {
  const st = env.settings;
  const langCode = env.language || 'en';
  const langMatch = SUPPORTED_LANGUAGES.find((l) => l.code === langCode);
  return {
    strictMode: Boolean(st?.strictMode),
    safeSearch: Boolean(st?.safeSearch),
    notifications: st?.notifications !== false,
    stayInControl: Boolean(st?.stayInControl),
    grayscaleMode: Boolean(st?.grayscaleMode),
    askEveryTime: st?.askEveryTime !== false,
    theme: normalizeThemePreference(st?.theme),
    language: langMatch ? `${langMatch.code} (${langMatch.label})` : langCode,
    wakeHour: st?.wakeHour ?? 8,
    sleepHour: st?.sleepHour ?? 22,
    workMinutes: Math.max(1, Math.round((env.focusSession?.duration || 25 * 60) / 60)),
    shortBreakMinutes: Math.max(
      1,
      Math.round((st?.shortBreakDuration ?? env.breakDuration ?? 5 * 60) / 60)
    ),
    longBreakMinutes: Math.max(1, Math.round((st?.longBreakDuration ?? 15 * 60) / 60)),
    longBreakInterval: st?.longBreakInterval ?? 4,
    autoStartBreaks: Boolean(st?.autoStartBreaks),
    autoStartFocus: Boolean(st?.autoStartFocus),
    isBlockAllExceptEnabled: Boolean(st?.isBlockAllExceptEnabled),
    focusAllowedSites: st?.focusAllowedSites ?? [],
    isSoundEnabled: Boolean(st?.isSoundEnabled),
    selectedSound: st?.selectedSound || 'rain',
    soundVolume: st?.soundVolume ?? 0.5,
    isVoiceEnabled: st?.isVoiceEnabled !== false,
    voiceURI: st?.voiceURI || '',
    voiceVolume: st?.voiceVolume ?? 0.8,
    aiInferenceMode: normalizeInferencePreference(st?.aiInferenceMode),
    aiCloudModel: normalizeCloudModel(st?.aiCloudModel),
    onDeviceNanoStatus: env.onDeviceStatus ?? 'unknown',
    isIncognitoAllowed: env.isIncognitoAllowed,
    uninstallProtectionActive: Boolean(env.isAdminInstalled),
    signedIn: Boolean(env.user),
    leaderboardPublic: env.user ? Boolean(env.userProfile?.sharingPreferences?.isPublic ?? true) : null,
    shareTopSiteWithFriends: env.user
      ? Boolean(env.userProfile?.sharingPreferences?.shareTopSite ?? true)
      : null,
  };
}

export const settingsTools: GuardianToolSpec[] = [
  {
    name: 'search_settings',
    description:
      'Search Focus Guardian settings by keywords or category. Returns setting ID, description, allowedValues, currentValue, canAiChangeDirectly, and executionBehavior.',
    categories: ['settings'],
    riskLevel: 'read_only',
    localSignature: 'search_settings(query: string, category?: string)',
    declaration: {
      name: 'search_settings',
      description:
        'Search Focus Guardian settings by keyword(s) or category. Returns each matching setting ID, description, allowed values/range, current live value, and whether AI can update it directly or if the extension renders a widget.',
      parameters: Schema.object({
        properties: {
          query: Schema.string({
            description:
              'Keywords describing the setting(s), e.g. "theme", "cloud model", "pomodoro break", "sound", "incognito", "reset", or "all".',
          }),
          category: Schema.enumString({
            enum: [
              'all',
              'guardian-ai',
              'general',
              'protection',
              'deep-work',
              'audio',
              'account',
              'data',
            ],
            description:
              'Optional category filter: all, guardian-ai, general, protection, deep-work, audio, account, data',
          }),
        },
        optionalProperties: ['category'],
      }),
    },
    validateArgs: (raw) => {
      const query = typeof raw.query === 'string' ? raw.query.trim() : '';
      const category = typeof raw.category === 'string' ? raw.category.trim() : undefined;
      return {
        ok: true,
        args: {
          query: query || 'all',
          ...(category ? { category } : {}),
        },
      };
    },
    execute: async (args, env) => {
      const snapshot = buildRuntimeSnapshot(env);
      const matches = searchSettingsCatalog(
        String(args.query || 'all'),
        snapshot,
        args.category ? String(args.category) : undefined
      );

      return {
        summary: `Found ${matches.length} setting${matches.length === 1 ? '' : 's'} for "${args.query}"`,
        data: {
          ok: true,
          query: args.query,
          totalSettingsCount: SETTINGS_CATALOG.length,
          count: matches.length,
          matches: matches.slice(0, 24),
        },
      };
    },
  },
  {
    name: 'get_settings',
    description: 'Read all current Focus Guardian extension settings cleanly without making changes.',
    categories: ['settings'],
    riskLevel: 'read_only',
    localSignature: 'get_settings()',
    declaration: {
      name: 'get_settings',
      description: 'Read all current Focus Guardian extension settings.',
    },
    validateArgs: () => ({ ok: true, args: {} }),
    execute: async (_args, env) => ({
      summary: 'Read extension settings',
      data: buildPublicSettingsView(env),
    }),
  },
  {
    name: 'explain_setting',
    description:
      'Explain what a specific Focus Guardian setting does, its allowed values, current value, and whether AI can update it directly.',
    categories: ['settings'],
    riskLevel: 'read_only',
    localSignature: 'explain_setting(settingName: string)',
    declaration: {
      name: 'explain_setting',
      description:
        'Look up the meaning, allowed values, current value, and execution behavior of a Focus Guardian setting without changing it.',
      parameters: Schema.object({
        properties: {
          settingName: Schema.string({
            description:
              'Setting ID or name, e.g. strict-mode, appearance-theme, ai-cloud-model, stay-in-control',
          }),
        },
      }),
    },
    validateArgs: (raw) => {
      const name = typeof raw.settingName === 'string' ? raw.settingName.trim() : '';
      if (!name) {
        return { ok: false, error: 'settingName is required.' };
      }
      return { ok: true, args: { settingName: name } };
    },
    execute: async (args, env) => {
      const snapshot = buildRuntimeSnapshot(env);
      const resolvedId = resolveSettingId(String(args.settingName));
      const entry = resolvedId ? getSettingEntry(resolvedId) : undefined;

      if (!entry) {
        const suggestions = searchSettingsCatalog(String(args.settingName), snapshot).slice(0, 5);
        return {
          summary: `Searched for "${args.settingName}"`,
          data: {
            ok: false,
            error: `Exact setting "${args.settingName}" not found.`,
            suggestions,
          },
        };
      }

      const [resultItem] = searchSettingsCatalog(entry.id, snapshot);
      return {
        summary: `Explained ${entry.title}`,
        data: {
          ok: true,
          ...(resultItem || {
            id: entry.id,
            title: entry.title,
            category: entry.category,
            description: entry.description,
            allowedValues: entry.getAllowedValues(snapshot),
            currentValue: entry.getCurrentValue(snapshot),
            aiPolicy: entry.aiPolicy,
            aiPolicySummary: entry.aiPolicySummary,
          }),
        },
      };
    },
  },
  {
    name: 'render_setting_widget',
    description:
      'Render interactive setting widget(s) inside the chat UI so the user can interact directly. Use for user-only/risky settings or when user explicitly asks to see a setting control.',
    categories: ['settings'],
    riskLevel: 'read_only',
    localSignature: 'render_setting_widget(settingIds: string[])',
    declaration: {
      name: 'render_setting_widget',
      description:
        'Render live interactive setting widget(s) inside the chat response bubble so the user can interact directly. Only use when the user explicitly asks to see/open a setting widget in chat, or when executionBehavior is EXTENSION_WILL_RENDER_WIDGET / turning ON a turn_off_only setting.',
      parameters: Schema.object({
        properties: {
          settingIds: Schema.array({
            items: Schema.string(),
            description:
              'Array of 1 to 4 setting IDs (from search_settings), e.g. ["ai-cloud-model"], ["safe-search"], ["reset-all-data"].',
          }),
        },
      }),
    },
    validateArgs: (raw) => {
      const rawList = Array.isArray(raw.settingIds)
        ? raw.settingIds
        : typeof raw.settingId === 'string'
        ? [raw.settingId]
        : typeof raw.settingIds === 'string'
        ? [raw.settingIds]
        : [];
      const cleaned = rawList
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
      if (cleaned.length === 0) {
        return { ok: false, error: 'At least one settingId in settingIds is required.' };
      }
      return { ok: true, args: { settingIds: cleaned.slice(0, 4) } };
    },
    execute: async (args, env) => {
      const snapshot = buildRuntimeSnapshot(env);
      const requested = (args.settingIds as string[]) || [];
      const resolvedIds: string[] = [];
      const unresolved: string[] = [];

      for (const rawId of requested) {
        let id = resolveSettingId(rawId);
        if (!id) {
          const topMatch = searchSettingsCatalog(rawId, snapshot)[0];
          id = topMatch?.id ?? null;
        }
        if (id && !resolvedIds.includes(id)) {
          resolvedIds.push(id);
        } else if (!id) {
          unresolved.push(rawId);
        }
      }

      if (resolvedIds.length === 0) {
        return {
          summary: 'No matching setting widget found',
          data: {
            ok: false,
            error: `Could not match setting(s): ${unresolved.join(', ')}. Call search_settings first.`,
          },
        };
      }

      const widgets = resolvedIds
        .map((id) => getSettingEntry(id))
        .filter((e): e is NonNullable<typeof e> => Boolean(e))
        .map((entry) => ({
          id: entry.id,
          title: entry.title,
          description: entry.description,
          allowedValues: entry.getAllowedValues(snapshot),
          currentValue: entry.getCurrentValue(snapshot),
          aiPolicy: entry.aiPolicy,
        }));

      return {
        summary: `Rendered setting widget${widgets.length > 1 ? 's' : ''}: ${widgets
          .map((w) => w.title)
          .join(', ')}`,
        renderSettingIds: resolvedIds,
        data: {
          ok: true,
          renderedWidgets: widgets,
          ...(unresolved.length > 0 ? { unresolved } : {}),
        },
      };
    },
  },
  {
    name: 'update_settings',
    description:
      'Suggest/apply a setting change. Extension code decides: safe settings update immediately; risky/user-only or turning-ON restricted settings automatically render the interactive widget in chat instead.',
    categories: ['settings'],
    riskLevel: 'reversible',
    localSignature: 'update_settings(settingId: string, value?: string|boolean|number)',
    declaration: {
      name: 'update_settings',
      description:
        'Suggest or apply a Focus Guardian setting change. You can pass { settingId, value } (using the id from search_settings) OR specific setting fields. Extension code enforces safety: safe settings apply immediately; risky/user-only or disallowed changes automatically render the interactive widget in chat instead.',
      parameters: Schema.object({
        properties: {
          settingId: Schema.string({
            description:
              'Setting ID from search_settings, e.g. "appearance-theme", "strict-mode", "ai-cloud-model".',
          }),
          value: Schema.string({
            description:
              'Target value for settingId (e.g. "light", "true", "false", "hi", or JSON for multi-field settings).',
          }),
          strictMode: Schema.boolean({ description: 'Enable or disable Strict Mode' }),
          stayInControl: Schema.boolean({ description: 'Enable or disable Stay in Control' }),
          askEveryTime: Schema.boolean({ description: 'Enable or disable Ask Every Time' }),
          grayscaleMode: Schema.boolean({ description: 'Enable or disable Grayscale Mode' }),
          notifications: Schema.boolean({ description: 'Enable or disable limit notifications' }),
          autoStartBreaks: Schema.boolean({ description: 'Automatically start breaks' }),
          autoStartFocus: Schema.boolean({ description: 'Automatically start next focus sprint' }),
          safeSearch: Schema.boolean({
            description: 'false turns off directly; true renders widget',
          }),
          isSoundEnabled: Schema.boolean({
            description: 'false turns off directly; true renders widget',
          }),
          isVoiceEnabled: Schema.boolean({
            description: 'false turns off directly; true renders widget',
          }),
          isBlockAllExceptEnabled: Schema.boolean({
            description: 'false turns off directly; true renders widget',
          }),
          wakeHour: Schema.integer({ description: 'Active window start hour (0-23)' }),
          sleepHour: Schema.integer({ description: 'Active window end hour (0-23)' }),
          workMinutes: Schema.integer({ description: 'Pomodoro focus duration in minutes (1-720)' }),
          shortBreakMinutes: Schema.integer({ description: 'Short break duration in minutes (1-720)' }),
          longBreakMinutes: Schema.integer({ description: 'Long break duration in minutes (1-720)' }),
          longBreakInterval: Schema.integer({ description: 'Sessions before long break (1-20)' }),
          theme: Schema.enumString({
            enum: ['light', 'dark', 'system'],
            description: 'One of: light, dark, system',
          }),
          language: Schema.string({
            description: 'App language code or name, e.g. en, es, de, fr, hi, ja, ko',
          }),
          aiInferenceMode: Schema.enumString({
            enum: ['prefer_on_device', 'prefer_in_cloud', 'only_on_device'],
            description: 'One of: prefer_on_device, prefer_in_cloud, only_on_device',
          }),
          soundVolume: Schema.number({ description: 'Ambient sound volume from 0 to 1' }),
          voiceVolume: Schema.number({ description: 'Voice announcement volume from 0 to 1' }),
          selectedSound: Schema.string({ description: 'Sound ID: rain, fire, breeze, or custom ID' }),
          voiceURI: Schema.string({ description: 'System TTS voice URI' }),
        },
        optionalProperties: [
          'settingId',
          'value',
          'strictMode',
          'stayInControl',
          'askEveryTime',
          'grayscaleMode',
          'notifications',
          'autoStartBreaks',
          'autoStartFocus',
          'safeSearch',
          'isSoundEnabled',
          'isVoiceEnabled',
          'isBlockAllExceptEnabled',
          'wakeHour',
          'sleepHour',
          'workMinutes',
          'shortBreakMinutes',
          'longBreakMinutes',
          'longBreakInterval',
          'theme',
          'language',
          'aiInferenceMode',
          'soundVolume',
          'voiceVolume',
          'selectedSound',
          'voiceURI',
        ],
      }),
    },
    validateArgs: (raw) => {
      const { mappedRaw, missingValueForId, userOnlyWidgetId } = mapSettingIdAndValueToRaw(raw);
      const patches: Partial<Settings> = {};
      const extra: {
        language?: string;
        workMinutes?: number;
        shortBreakMinutes?: number;
        missingValueForId?: string;
        blockedWidgets: Array<{ settingId: string; reason: string }>;
      } = { blockedWidgets: [] };
      const errors: string[] = [];

      if (userOnlyWidgetId) {
        const entry = getSettingEntry(userOnlyWidgetId);
        extra.blockedWidgets.push({
          settingId: userOnlyWidgetId,
          reason:
            entry?.aiPolicySummary ||
            `${userOnlyWidgetId} requires direct user interaction; rendered the interactive widget in chat.`,
        });
      }

      if (missingValueForId) {
        extra.missingValueForId = missingValueForId;
      }

      const directBoolKeys: Array<keyof Settings> = [
        'strictMode',
        'stayInControl',
        'askEveryTime',
        'grayscaleMode',
        'notifications',
        'autoStartBreaks',
        'autoStartFocus',
      ];
      for (const key of directBoolKeys) {
        if (mappedRaw[key] !== undefined) {
          const parsedBool = parseLooseBoolean(mappedRaw[key]);
          if (parsedBool === null) {
            errors.push(`${key} must be a boolean`);
          } else {
            (patches as any)[key] = parsedBool;
          }
        }
      }

      // Turn-OFF-only boolean settings
      const turnOffOnlyMap: Array<{
        key: 'safeSearch' | 'isSoundEnabled' | 'isVoiceEnabled' | 'isBlockAllExceptEnabled';
        settingId: string;
        label: string;
      }> = [
        { key: 'safeSearch', settingId: 'safe-search', label: 'Safe Search' },
        { key: 'isSoundEnabled', settingId: 'focus-soundscape', label: 'Focus Soundscape' },
        { key: 'isVoiceEnabled', settingId: 'voice-announcements', label: 'Voice Announcements' },
        {
          key: 'isBlockAllExceptEnabled',
          settingId: 'focus-allowlist',
          label: 'Block All Sites Except Allowlist',
        },
      ];

      for (const item of turnOffOnlyMap) {
        if (mappedRaw[item.key] !== undefined) {
          const parsedBool = parseLooseBoolean(mappedRaw[item.key]);
          if (parsedBool === null) {
            errors.push(`${item.key} must be a boolean`);
          } else if (parsedBool === true) {
            extra.blockedWidgets.push({
              settingId: item.settingId,
              reason: `Extension policy allows AI to turn OFF ${item.label}, but turning it ON must be done by the user. Rendered the interactive widget in chat.`,
            });
          } else {
            (patches as any)[item.key] = false;
          }
        }
      }

      // User-only fields redirected to widgets if passed by model
      if (mappedRaw.aiCloudModel !== undefined) {
        extra.blockedWidgets.push({
          settingId: 'ai-cloud-model',
          reason: 'Cloud Gemini Model is user-only; rendered the interactive widget in chat.',
        });
      }
      if (mappedRaw.focusAllowedSites !== undefined) {
        extra.blockedWidgets.push({
          settingId: 'focus-allowlist',
          reason: 'Allowlist domains are edited directly by the user; rendered the widget in chat.',
        });
      }

      if (mappedRaw.wakeHour !== undefined) {
        const h = Number(mappedRaw.wakeHour);
        if (!Number.isInteger(h) || h < 0 || h > 23) {
          errors.push('wakeHour must be an integer between 0 and 23');
        } else {
          patches.wakeHour = h;
        }
      }

      if (mappedRaw.sleepHour !== undefined) {
        const h = Number(mappedRaw.sleepHour);
        if (!Number.isInteger(h) || h < 0 || h > 23) {
          errors.push('sleepHour must be an integer between 0 and 23');
        } else {
          patches.sleepHour = h;
        }
      }

      if (mappedRaw.workMinutes !== undefined) {
        const m = Number(mappedRaw.workMinutes);
        if (!Number.isInteger(m) || m < 1 || m > 720) {
          errors.push('workMinutes must be an integer between 1 and 720');
        } else {
          extra.workMinutes = m;
        }
      }

      if (mappedRaw.shortBreakMinutes !== undefined) {
        const m = Number(mappedRaw.shortBreakMinutes);
        if (!Number.isInteger(m) || m < 1 || m > 720) {
          errors.push('shortBreakMinutes must be an integer between 1 and 720');
        } else {
          extra.shortBreakMinutes = m;
          patches.shortBreakDuration = m * 60;
        }
      }

      if (mappedRaw.longBreakMinutes !== undefined) {
        const m = Number(mappedRaw.longBreakMinutes);
        if (!Number.isInteger(m) || m < 1 || m > 720) {
          errors.push('longBreakMinutes must be an integer between 1 and 720');
        } else {
          patches.longBreakDuration = m * 60;
        }
      }

      if (mappedRaw.longBreakInterval !== undefined) {
        const n = Number(mappedRaw.longBreakInterval);
        if (!Number.isInteger(n) || n < 1 || n > 20) {
          errors.push('longBreakInterval must be an integer between 1 and 20');
        } else {
          patches.longBreakInterval = n;
        }
      }

      if (mappedRaw.soundVolume !== undefined) {
        const v = Number(mappedRaw.soundVolume);
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          errors.push('soundVolume must be between 0 and 1');
        } else {
          patches.soundVolume = Math.round(v * 100) / 100;
        }
      }

      if (mappedRaw.voiceVolume !== undefined) {
        const v = Number(mappedRaw.voiceVolume);
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          errors.push('voiceVolume must be between 0 and 1');
        } else {
          patches.voiceVolume = Math.round(v * 100) / 100;
        }
      }

      if (mappedRaw.selectedSound !== undefined) {
        if (typeof mappedRaw.selectedSound !== 'string' || !mappedRaw.selectedSound.trim()) {
          errors.push('selectedSound must be a non-empty string');
        } else {
          patches.selectedSound = mappedRaw.selectedSound.trim();
        }
      }

      if (mappedRaw.voiceURI !== undefined) {
        if (typeof mappedRaw.voiceURI !== 'string') {
          errors.push('voiceURI must be a string');
        } else {
          patches.voiceURI = mappedRaw.voiceURI;
        }
      }

      if (mappedRaw.theme !== undefined) {
        const normalized =
          typeof mappedRaw.theme === 'string' ? mappedRaw.theme.trim().toLowerCase() : '';
        if (!VALID_THEMES.has(normalized)) {
          errors.push('theme must be light, dark, or system');
        } else {
          patches.theme = normalized as Settings['theme'];
        }
      }

      if (mappedRaw.language !== undefined) {
        if (typeof mappedRaw.language !== 'string') {
          errors.push('language must be a string');
        } else {
          const resolved = resolveLanguageCode(mappedRaw.language);
          if (!resolved) {
            errors.push(
              `language must be one of: ${SUPPORTED_LANGUAGES.map((l) => `${l.code} (${l.label})`).join(', ')}`
            );
          } else {
            extra.language = resolved;
          }
        }
      }

      if (mappedRaw.aiInferenceMode !== undefined) {
        if (
          typeof mappedRaw.aiInferenceMode !== 'string' ||
          !VALID_INFERENCE_MODES.has(mappedRaw.aiInferenceMode)
        ) {
          errors.push(
            'aiInferenceMode must be prefer_on_device, prefer_in_cloud, or only_on_device'
          );
        } else {
          patches.aiInferenceMode = mappedRaw.aiInferenceMode as Settings['aiInferenceMode'];
        }
      }

      if (errors.length > 0) {
        return { ok: false, error: errors.join('; ') };
      }

      const hasAnyUpdate =
        Object.keys(patches).length > 0 ||
        extra.language !== undefined ||
        extra.workMinutes !== undefined ||
        extra.shortBreakMinutes !== undefined;

      if (!hasAnyUpdate && extra.blockedWidgets.length === 0 && !extra.missingValueForId) {
        return {
          ok: false,
          error: 'No valid supported settings fields were provided.',
        };
      }

      return {
        ok: true,
        args: {
          patches,
          ...extra,
        },
      };
    },
    execute: async (validated, env) => {
      if (validated.missingValueForId) {
        const snapshot = buildRuntimeSnapshot(env);
        const entry = getSettingEntry(String(validated.missingValueForId));
        return {
          summary: `Target value needed for ${entry?.title || validated.missingValueForId}`,
          data: {
            ok: false,
            needsUserChoice: true,
            settingId: validated.missingValueForId,
            title: entry?.title,
            currentValue: entry?.getCurrentValue(snapshot),
            allowedValues: entry?.getAllowedValues(snapshot),
            message: `Pick the natural next value or ask the user which of (${entry?.getAllowedValues(snapshot)}) they want—never mention internal IDs.`,
          },
        };
      }

      const patches = (validated.patches || {}) as Partial<Settings>;
      const blockedWidgets = (validated.blockedWidgets || []) as Array<{
        settingId: string;
        reason: string;
      }>;
      const before = buildPublicSettingsView(env) as Record<string, any>;

      const applied: Record<string, any> = {};
      const alreadySet: Record<string, any> = {};

      if (Object.keys(patches).length > 0) {
        const effectivePatches: Partial<Settings> = {};
        for (const [key, nextVal] of Object.entries(patches)) {
          const prevKey =
            key === 'longBreakDuration'
              ? 'longBreakMinutes'
              : key === 'shortBreakDuration'
              ? 'shortBreakMinutes'
              : key;
          const comparableNext =
            key === 'longBreakDuration' || key === 'shortBreakDuration'
              ? Math.round(Number(nextVal) / 60)
              : nextVal;

          if (before[prevKey] === comparableNext) {
            alreadySet[prevKey] = comparableNext;
          } else {
            (effectivePatches as any)[key] = nextVal;
            applied[prevKey] = comparableNext;
          }
        }
        if (Object.keys(effectivePatches).length > 0) {
          await env.updateSettings(effectivePatches);
        }
      }

      if (typeof validated.language === 'string') {
        const prevLang = env.language || 'en';
        if (prevLang === validated.language) {
          alreadySet.language = validated.language;
        } else if (env.updateLanguage) {
          await env.updateLanguage(validated.language);
          applied.language = validated.language;
        } else {
          blockedWidgets.push({
            settingId: 'app-language',
            reason: 'Language updater unavailable here; rendered the Language widget in chat.',
          });
        }
      }

      if (typeof validated.workMinutes === 'number') {
        if (before.workMinutes === validated.workMinutes) {
          alreadySet.workMinutes = validated.workMinutes;
        } else if (env.updateWorkDuration) {
          await env.updateWorkDuration(validated.workMinutes);
          applied.workMinutes = validated.workMinutes;
        } else {
          blockedWidgets.push({
            settingId: 'pomodoro-durations',
            reason: 'Timer duration updater unavailable here; rendered Timer Durations widget.',
          });
        }
      }

      if (typeof validated.shortBreakMinutes === 'number') {
        if (before.shortBreakMinutes === validated.shortBreakMinutes) {
          alreadySet.shortBreakMinutes = validated.shortBreakMinutes;
        } else if (env.updateShortBreakDuration) {
          await env.updateShortBreakDuration(validated.shortBreakMinutes);
          applied.shortBreakMinutes = validated.shortBreakMinutes;
        }
      }

      const renderSettingIds = Array.from(new Set(blockedWidgets.map((b) => b.settingId)));
      const appliedKeys = Object.keys(applied);
      const alreadyKeys = Object.keys(alreadySet);

      const summaryParts: string[] = [];
      if (appliedKeys.length > 0) summaryParts.push(`Updated: ${appliedKeys.join(', ')}`);
      if (alreadyKeys.length > 0) summaryParts.push(`Already set: ${alreadyKeys.join(', ')}`);
      if (renderSettingIds.length > 0) {
        summaryParts.push(`Rendered widget(s): ${renderSettingIds.join(', ')}`);
      }

      const hasAppliedOrAlready = appliedKeys.length > 0 || alreadyKeys.length > 0;
      const ok = hasAppliedOrAlready || renderSettingIds.length > 0;

      return {
        summary: summaryParts.join(' | ') || 'Processed settings request',
        ...(renderSettingIds.length > 0 ? { renderSettingIds } : {}),
        data: {
          ok,
          updated: applied,
          alreadySet,
          ...(blockedWidgets.length > 0
            ? {
                blockedByPolicy: blockedWidgets,
                renderedSettingWidgets: renderSettingIds,
              }
            : {}),
        },
      };
    },
  },
];
