import { Schema } from 'firebase/ai';
import type { Settings } from '../../../types';
import { normalizeCloudModel } from '../../config';
import type { GuardianToolEnv, GuardianToolSpec } from '../types';

const SETTING_EXPLANATIONS: Record<string, { label: string; description: string; values: string }> = {
  strictMode: {
    label: 'Strict Mode',
    description: 'Locks focus limits and requires confirmation before ending focus sessions or relaxing strict rules.',
    values: 'boolean (true / false)',
  },
  safeSearch: {
    label: 'SafeSearch Enforcement',
    description: 'Enforces safe search filtering across supported search engines.',
    values: 'boolean (true / false)',
  },
  notifications: {
    label: 'Notifications',
    description: 'Shows browser alerts for session completions and site limit reminders.',
    values: 'boolean (true / false)',
  },
  stayInControl: {
    label: 'Stay in Control',
    description: 'Automatically chains focus sessions back-to-back; taking a distracting break requires asking Guardian AI first.',
    values: 'boolean (true / false)',
  },
  wakeHour: {
    label: 'Wake Hour',
    description: 'Start hour of your daily active tracking window.',
    values: 'integer 0 to 23',
  },
  sleepHour: {
    label: 'Sleep Hour',
    description: 'End hour of your daily active tracking window.',
    values: 'integer 0 to 23',
  },
  isSoundEnabled: {
    label: 'Ambient Sound',
    description: 'Plays ambient background focus soundscapes while a focus session is active.',
    values: 'boolean (true / false)',
  },
  selectedSound: {
    label: 'Selected Soundscape',
    description: 'Soundscape track ID played during focus sessions (e.g. rain, forest, cafe, white-noise).',
    values: 'string',
  },
  soundVolume: {
    label: 'Sound Volume',
    description: 'Volume level for ambient focus audio.',
    values: 'number from 0 to 1',
  },
  isVoiceEnabled: {
    label: 'Voice Announcements',
    description: 'Enables spoken timer and focus milestone announcements.',
    values: 'boolean (true / false)',
  },
  voiceVolume: {
    label: 'Voice Volume',
    description: 'Volume level for spoken announcements.',
    values: 'number from 0 to 1',
  },
  longBreakDuration: {
    label: 'Long Break Duration',
    description: 'Duration of long breaks in seconds (60 to 3600).',
    values: 'integer seconds (60 to 3600)',
  },
  longBreakInterval: {
    label: 'Long Break Interval',
    description: 'Number of focus sprints before a long break.',
    values: 'integer 1 to 12',
  },
  autoStartBreaks: {
    label: 'Auto-Start Breaks',
    description: 'Automatically starts break timers when a focus session finishes.',
    values: 'boolean (true / false)',
  },
  autoStartFocus: {
    label: 'Auto-Start Focus',
    description: 'Automatically starts the next focus session after a break ends.',
    values: 'boolean (true / false)',
  },
  isBlockAllExceptEnabled: {
    label: 'Block All Except Allowlist',
    description: 'During Deep Work, blocks all sites except your explicit allowed domains list.',
    values: 'boolean (true / false)',
  },
  aiInferenceMode: {
    label: 'Hybrid AI Inference Preference',
    description: 'Controls whether on-device Gemini Nano or cloud Gemini is preferred.',
    values: 'prefer_on_device | prefer_in_cloud | only_on_device | only_in_cloud',
  },
  aiCloudModel: {
    label: 'Cloud Gemini Model',
    description: 'Selects which Gemini cloud model is used when falling back or running in cloud.',
    values: 'gemini-3.5-flash-lite | gemini-3.8-flash | gemini-4-hydrogen',
  },
  theme: {
    label: 'Theme',
    description: 'UI appearance mode.',
    values: 'light | dark | system',
  },
};

const VALID_INFERENCE_MODES = new Set([
  'prefer_on_device',
  'prefer_in_cloud',
  'only_on_device',
  'only_in_cloud',
]);
const VALID_CLOUD_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
]);
const VALID_THEMES = new Set(['light', 'dark', 'system']);

function buildPublicSettingsView(st: Settings | null) {
  return {
    strictMode: Boolean(st?.strictMode),
    safeSearch: Boolean(st?.safeSearch),
    notifications: st?.notifications !== false,
    stayInControl: Boolean(st?.stayInControl),
    theme: st?.theme || 'dark',
    wakeHour: st?.wakeHour ?? 8,
    sleepHour: st?.sleepHour ?? 22,
    isSoundEnabled: Boolean(st?.isSoundEnabled),
    selectedSound: st?.selectedSound || 'rain',
    soundVolume: st?.soundVolume ?? 0.5,
    isVoiceEnabled: st?.isVoiceEnabled !== false,
    voiceVolume: st?.voiceVolume ?? 0.8,
    longBreakDurationMinutes: Math.round((st?.longBreakDuration ?? 900) / 60),
    longBreakInterval: st?.longBreakInterval ?? 4,
    autoStartBreaks: Boolean(st?.autoStartBreaks),
    autoStartFocus: Boolean(st?.autoStartFocus),
    isBlockAllExceptEnabled: Boolean(st?.isBlockAllExceptEnabled),
    aiInferenceMode: st?.aiInferenceMode || 'prefer_on_device',
    aiCloudModel: normalizeCloudModel(st?.aiCloudModel),
  };
}

export const settingsTools: GuardianToolSpec[] = [
  {
    name: 'get_settings',
    description: 'Read current Focus Guardian extension settings cleanly without making changes.',
    categories: ['settings', 'focus', 'break'],
    riskLevel: 'read_only',
    localSignature: 'get_settings()',
    declaration: {
      name: 'get_settings',
      description: 'Read current Focus Guardian extension settings.',
      parameters: Schema.object({ properties: {} }),
    },
    validateArgs: () => ({ ok: true, args: {} }),
    execute: async (_args, env) => ({
      summary: 'Read extension settings',
      data: buildPublicSettingsView(env.settings),
    }),
  },
  {
    name: 'explain_setting',
    description:
      'Explain what a specific Focus Guardian setting does and its current value, without modifying it.',
    categories: ['settings'],
    riskLevel: 'read_only',
    localSignature: 'explain_setting(settingName: string)',
    declaration: {
      name: 'explain_setting',
      description:
        'Look up the meaning, allowed values, and current value of a Focus Guardian setting without changing it.',
      parameters: Schema.object({
        properties: {
          settingName: Schema.string({
            description:
              'Setting key or name, e.g. strictMode, stayInControl, safeSearch, aiInferenceMode, wakeHour',
          }),
        },
        required: ['settingName'],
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
      const query = String(args.settingName).toLowerCase().replace(/[^a-z]/g, '');
      const matchedKey = Object.keys(SETTING_EXPLANATIONS).find(
        (k) =>
          k.toLowerCase() === query ||
          SETTING_EXPLANATIONS[k].label.toLowerCase().replace(/[^a-z]/g, '').includes(query)
      );

      if (!matchedKey) {
        return {
          summary: `Unknown setting "${args.settingName}"`,
          data: {
            ok: false,
            error: `Setting "${args.settingName}" not found.`,
            supportedSettings: Object.keys(SETTING_EXPLANATIONS),
          },
        };
      }

      const info = SETTING_EXPLANATIONS[matchedKey];
      const currentSettings = buildPublicSettingsView(env.settings) as Record<string, any>;
      return {
        summary: `Explained ${info.label}`,
        data: {
          ok: true,
          key: matchedKey,
          label: info.label,
          description: info.description,
          allowedValues: info.values,
          currentValue: currentSettings[matchedKey],
        },
      };
    },
  },
  {
    name: 'update_settings',
    description:
      'Validate and update supported Focus Guardian settings. Weakening protection flags (strictMode=false, safeSearch=false, stayInControl=false) requires confirmation.',
    categories: ['settings'],
    riskLevel: 'consequential',
    localSignature:
      'update_settings({ strictMode?, safeSearch?, notifications?, stayInControl?, isSoundEnabled?, isVoiceEnabled?, wakeHour?, sleepHour?, theme?, aiInferenceMode?, aiCloudModel? })',
    declaration: {
      name: 'update_settings',
      description:
        'Update validated Focus Guardian settings (strictMode, safeSearch, notifications, stayInControl, isSoundEnabled, isVoiceEnabled, wakeHour, sleepHour, theme, aiInferenceMode, aiCloudModel, autoStartBreaks, autoStartFocus).',
      parameters: Schema.object({
        properties: {
          strictMode: Schema.boolean({ description: 'Enable or disable Strict Mode' }),
          safeSearch: Schema.boolean({ description: 'Enable or disable SafeSearch' }),
          notifications: Schema.boolean({ description: 'Enable or disable notifications' }),
          stayInControl: Schema.boolean({ description: 'Enable or disable Stay in Control' }),
          isSoundEnabled: Schema.boolean({ description: 'Enable or disable ambient focus audio' }),
          isVoiceEnabled: Schema.boolean({ description: 'Enable or disable voice announcements' }),
          autoStartBreaks: Schema.boolean({ description: 'Automatically start breaks' }),
          autoStartFocus: Schema.boolean({ description: 'Automatically start next focus sprint' }),
          isBlockAllExceptEnabled: Schema.boolean({
            description: 'Block all sites except allowlist during Deep Work',
          }),
          wakeHour: Schema.integer({ description: 'Active window start hour (0-23)' }),
          sleepHour: Schema.integer({ description: 'Active window end hour (0-23)' }),
          theme: Schema.string({ description: 'One of: light, dark, system' }),
          aiInferenceMode: Schema.string({
            description: 'One of: prefer_on_device, prefer_in_cloud, only_on_device, only_in_cloud',
          }),
          aiCloudModel: Schema.string({
            description: 'One of: gemini-3.5-flash-lite, gemini-3.8-flash, gemini-4-hydrogen',
          }),
        },
      }),
    },
    validateArgs: (raw) => {
      const patches: Partial<Settings> = {};
      const errors: string[] = [];

      const boolKeys: Array<keyof Settings> = [
        'strictMode',
        'safeSearch',
        'notifications',
        'stayInControl',
        'isSoundEnabled',
        'isVoiceEnabled',
        'autoStartBreaks',
        'autoStartFocus',
        'isBlockAllExceptEnabled',
      ];
      for (const key of boolKeys) {
        if (raw[key] !== undefined) {
          if (typeof raw[key] !== 'boolean') {
            errors.push(`${key} must be a boolean`);
          } else {
            (patches as any)[key] = raw[key];
          }
        }
      }

      if (raw.wakeHour !== undefined) {
        const h = Number(raw.wakeHour);
        if (!Number.isInteger(h) || h < 0 || h > 23) {
          errors.push('wakeHour must be an integer between 0 and 23');
        } else {
          patches.wakeHour = h;
        }
      }

      if (raw.sleepHour !== undefined) {
        const h = Number(raw.sleepHour);
        if (!Number.isInteger(h) || h < 0 || h > 23) {
          errors.push('sleepHour must be an integer between 0 and 23');
        } else {
          patches.sleepHour = h;
        }
      }

      if (raw.soundVolume !== undefined) {
        const v = Number(raw.soundVolume);
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          errors.push('soundVolume must be between 0 and 1');
        } else {
          patches.soundVolume = v;
        }
      }

      if (raw.voiceVolume !== undefined) {
        const v = Number(raw.voiceVolume);
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          errors.push('voiceVolume must be between 0 and 1');
        } else {
          patches.voiceVolume = v;
        }
      }

      if (raw.theme !== undefined) {
        if (typeof raw.theme !== 'string' || !VALID_THEMES.has(raw.theme)) {
          errors.push('theme must be light, dark, or system');
        } else {
          patches.theme = raw.theme as Settings['theme'];
        }
      }

      if (raw.aiInferenceMode !== undefined) {
        if (
          typeof raw.aiInferenceMode !== 'string' ||
          !VALID_INFERENCE_MODES.has(raw.aiInferenceMode)
        ) {
          errors.push(
            'aiInferenceMode must be prefer_on_device, prefer_in_cloud, only_on_device, or only_in_cloud'
          );
        } else {
          patches.aiInferenceMode = raw.aiInferenceMode as Settings['aiInferenceMode'];
        }
      }

      if (raw.aiCloudModel !== undefined) {
        if (typeof raw.aiCloudModel !== 'string' || !VALID_CLOUD_MODELS.has(raw.aiCloudModel)) {
          errors.push(
            'aiCloudModel must be gemini-3.5-flash-lite, gemini-3.8-flash, or gemini-4-hydrogen'
          );
        } else {
          patches.aiCloudModel = normalizeCloudModel(raw.aiCloudModel);
        }
      }

      if (errors.length > 0) {
        return { ok: false, error: errors.join('; ') };
      }
      if (Object.keys(patches).length === 0) {
        return {
          ok: false,
          error: 'No valid supported settings fields were provided.',
        };
      }
      return { ok: true, args: patches };
    },
    requiresConfirmation: (patches, env) => {
      const weakening: string[] = [];
      if (patches.strictMode === false && env.settings?.strictMode) weakening.push('Strict Mode');
      if (patches.safeSearch === false && env.settings?.safeSearch) weakening.push('SafeSearch');
      if (patches.stayInControl === false && env.settings?.stayInControl)
        weakening.push('Stay in Control');
      if (patches.isBlockAllExceptEnabled === false && env.settings?.isBlockAllExceptEnabled)
        weakening.push('Allowlist Lock');

      if (weakening.length === 0) return null;

      return {
        kind: 'guardrail',
        title: `Confirm disabling ${weakening.join(', ')}`,
        summary: `This will relax your active protection safeguards (${weakening.join(', ')}).`,
        meta: ['Guardrail change', 'Confirmation required'],
        primaryLabel: 'Confirm change',
        secondaryLabel: 'Keep enabled',
        pendingTool: {
          name: 'update_settings',
          args: patches,
        },
      };
    },
    execute: async (patches, env) => {
      await env.updateSettings(patches as Partial<Settings>);
      const changedKeys = Object.keys(patches);
      return {
        summary: `Updated settings: ${changedKeys.join(', ')}`,
        data: {
          ok: true,
          updated: patches,
        },
      };
    },
  },
];
