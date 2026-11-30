import { Schema, type FunctionDeclaration } from 'firebase/ai';
import { dbService } from '../services/db';
import { IS_EXTENSION, STORAGE_KEYS } from '../constants';
import { GuardianGoalSession, Settings, TrackedSite, FocusHistory } from '../types';

export interface GuardianToolContext {
  sites: TrackedSite[];
  focusHistory: FocusHistory[];
  settings: Settings | null;
  updateSettings: (patches: Partial<Settings>) => void;
  guardianSession: GuardianGoalSession | null;
  onStartGuardianSession: (goal: string, durationMinutes: number, strictMode: boolean) => Promise<void>;
  onEndGuardianSession: () => Promise<void>;
  onGrantBreak: (minutes: number, reason: string) => Promise<void>;
  onOverrideSite: (domain: string, url: string | undefined, allow: boolean, durationMinutes?: number, reason?: string) => Promise<void>;
}

export interface GuardianToolResult {
  summary: string;
  data: Record<string, any>;
}

/**
 * Firebase AI Logic FunctionDeclarations for AI #2 (Supreme Court).
 */
export const GUARDIAN_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_usage_stats',
    description:
      'Fetch today’s browsing usage stats (total screen time, top websites with minutes, short videos watched, and completed deep work focus minutes) to evaluate break or distraction requests.',
    parameters: Schema.object({
      properties: {},
    }),
  },
  {
    name: 'get_focus_status',
    description:
      'Get current Focus Guardian goal, remaining session time, strict mode status, and Stay in Control status.',
    parameters: Schema.object({
      properties: {},
    }),
  },
  {
    name: 'allow_site',
    description:
      'Override the classifier to ALLOW a specific domain or URL for the current focus session (or a bounded duration in minutes) and immediately dismiss its blockscreen.',
    parameters: Schema.object({
      properties: {
        domain: Schema.string({ description: 'Normalized domain to allow, e.g. youtube.com or reddit.com' }),
        url: Schema.string({ description: 'Optional exact URL to allow instead of whole domain' }),
        durationMinutes: Schema.integer({
          description: 'Optional temporary allow duration in minutes (omit for rest of session)',
        }),
        reason: Schema.string({ description: 'Brief human-readable reason for allowing' }),
      },
      required: ['domain'],
    }),
  },
  {
    name: 'block_site',
    description:
      'Override the classifier to BLOCK a specific domain or URL for the current focus session.',
    parameters: Schema.object({
      properties: {
        domain: Schema.string({ description: 'Normalized domain to block, e.g. x.com' }),
        url: Schema.string({ description: 'Optional exact URL to block' }),
        reason: Schema.string({ description: 'Brief human-readable reason for blocking' }),
      },
      required: ['domain'],
    }),
  },
  {
    name: 'start_focus_session',
    description: 'Start a new Focus Guardian goal session with a specific goal, duration, and optional strict mode.',
    parameters: Schema.object({
      properties: {
        goal: Schema.string({ description: 'Specific single task goal for the session' }),
        durationMinutes: Schema.integer({ description: 'Session length in minutes (5 to 240)' }),
        strictMode: Schema.boolean({ description: 'Whether to enable Strict Mode for this session' }),
      },
      required: ['goal', 'durationMinutes'],
    }),
  },
  {
    name: 'end_focus_session',
    description: 'End the currently active Focus Guardian session (respect Strict Mode unless justified).',
    parameters: Schema.object({
      properties: {
        reason: Schema.string({ description: 'Reason the session is ending early or completing' }),
      },
    }),
  },
  {
    name: 'grant_controlled_break',
    description:
      'Grant a timed relaxation/distraction break (e.g. 5-20 minutes) after checking usage stats, temporarily pausing AI blocking until the break ends.',
    parameters: Schema.object({
      properties: {
        minutes: Schema.integer({ description: 'Break length in minutes (1 to 45)' }),
        reason: Schema.string({ description: 'Short explanation of the granted break' }),
      },
      required: ['minutes'],
    }),
  },
  {
    name: 'get_settings',
    description: 'Read the user’s current Focus Guardian extension settings.',
    parameters: Schema.object({
      properties: {},
    }),
  },
  {
    name: 'update_settings',
    description:
      'Update Focus Guardian extension settings such as strictMode, safeSearch, notifications, stayInControl, isSoundEnabled, isVoiceEnabled, or aiInferenceMode.',
    parameters: Schema.object({
      properties: {
        strictMode: Schema.boolean({ description: 'Lock limits during focus' }),
        safeSearch: Schema.boolean({ description: 'Enforce SafeSearch' }),
        notifications: Schema.boolean({ description: 'Enable limit notifications' }),
        stayInControl: Schema.boolean({ description: 'Chain sessions automatically and require AI check for breaks' }),
        isSoundEnabled: Schema.boolean({ description: 'Enable ambient focus soundscape' }),
        isVoiceEnabled: Schema.boolean({ description: 'Enable spoken voice announcements' }),
        aiInferenceMode: Schema.string({
          description: 'One of: prefer_on_device, prefer_in_cloud, only_on_device, only_in_cloud',
        }),
      },
    }),
  },
];

export async function executeGuardianTool(
  name: string,
  args: Record<string, any> = {},
  ctx: GuardianToolContext
): Promise<GuardianToolResult> {
  switch (name) {
    case 'get_usage_stats': {
      const liveSites = ctx.sites.length > 0 ? ctx.sites : await dbService.getSites();
      const totalSeconds = liveSites.reduce((acc, s) => acc + (s.timeSpentToday || 0), 0);
      const topSites = [...liveSites]
        .filter((s) => (s.timeSpentToday || 0) > 0)
        .sort((a, b) => (b.timeSpentToday || 0) - (a.timeSpentToday || 0))
        .slice(0, 8)
        .map((s) => ({
          domain: s.domain === '__short-videos__' ? 'Short Videos' : s.domain,
          minutes: Math.round((s.timeSpentToday || 0) / 60),
          shortVideosCount: s.shortVideosCount,
        }));

      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const focusHist = ctx.focusHistory.length > 0 ? ctx.focusHistory : await dbService.getFocusHistory();
      const todayFocusMinutes = Math.round(
        focusHist
          .filter((h) => h.startTime >= todayStart.getTime())
          .reduce((acc, h) => acc + (h.duration || 0), 0) / 60
      );

      return {
        summary: `Checked today's usage (${Math.round(totalSeconds / 60)}m browsing, ${todayFocusMinutes}m deep work)`,
        data: {
          totalBrowsingMinutesToday: Math.round(totalSeconds / 60),
          deepWorkMinutesToday: todayFocusMinutes,
          topSitesToday: topSites,
        },
      };
    }

    case 'get_focus_status': {
      const s = ctx.guardianSession;
      const remainingMinutes =
        s && s.isActive ? Math.max(0, Math.ceil((s.endsAt - Date.now()) / 60000)) : 0;
      const breakRemainingMinutes =
        s && s.breakUntil && s.breakUntil > Date.now()
          ? Math.ceil((s.breakUntil - Date.now()) / 60000)
          : 0;
      return {
        summary: s?.isActive
          ? `Checked active goal (${remainingMinutes}m remaining)`
          : 'Checked focus status (no active session)',
        data: {
          hasActiveSession: Boolean(s?.isActive),
          goal: s?.goal || null,
          remainingMinutes,
          strictMode: Boolean(s?.strictMode ?? ctx.settings?.strictMode),
          stayInControl: Boolean(ctx.settings?.stayInControl),
          breakRemainingMinutes,
        },
      };
    }

    case 'allow_site': {
      const domain = String(args.domain || '')
        .toLowerCase()
        .replace(/^(https?:\/\/)?(www\.)?/, '')
        .split('/')[0]
        .trim();
      if (!domain) {
        return { summary: 'Allow failed (missing domain)', data: { ok: false, error: 'Missing domain' } };
      }
      const durationMinutes =
        typeof args.durationMinutes === 'number' && args.durationMinutes > 0
          ? Math.min(240, Math.round(args.durationMinutes))
          : undefined;
      await ctx.onOverrideSite(domain, args.url, true, durationMinutes, args.reason);
      return {
        summary: durationMinutes
          ? `Allowed ${domain} for ${durationMinutes} min`
          : `Allowed ${domain} for this session`,
        data: { ok: true, domain, durationMinutes: durationMinutes ?? 'session', allowed: true },
      };
    }

    case 'block_site': {
      const domain = String(args.domain || '')
        .toLowerCase()
        .replace(/^(https?:\/\/)?(www\.)?/, '')
        .split('/')[0]
        .trim();
      if (!domain) {
        return { summary: 'Block failed (missing domain)', data: { ok: false, error: 'Missing domain' } };
      }
      await ctx.onOverrideSite(domain, args.url, false, undefined, args.reason);
      return {
        summary: `Blocked ${domain} for this session`,
        data: { ok: true, domain, blocked: true },
      };
    }

    case 'start_focus_session': {
      const goal = String(args.goal || '').trim();
      const durationMinutes = Math.max(1, Math.min(240, Number(args.durationMinutes) || 25));
      const strictMode = Boolean(args.strictMode);
      if (!goal) {
        return { summary: 'Could not start session (missing goal)', data: { ok: false, error: 'Missing goal' } };
      }
      await ctx.onStartGuardianSession(goal, durationMinutes, strictMode);
      return {
        summary: `Started ${durationMinutes}m session: "${goal.slice(0, 42)}"`,
        data: { ok: true, goal, durationMinutes, strictMode },
      };
    }

    case 'end_focus_session': {
      await ctx.onEndGuardianSession();
      return {
        summary: 'Ended current focus session',
        data: { ok: true, ended: true, reason: args.reason || '' },
      };
    }

    case 'grant_controlled_break': {
      const minutes = Math.max(1, Math.min(45, Number(args.minutes) || 10));
      await ctx.onGrantBreak(minutes, String(args.reason || 'Controlled break'));
      return {
        summary: `Granted ${minutes}-minute controlled break`,
        data: { ok: true, minutes, breakUntil: Date.now() + minutes * 60_000 },
      };
    }

    case 'get_settings': {
      const st = ctx.settings || (await dbService.getSettings());
      return {
        summary: 'Read extension settings',
        data: {
          strictMode: Boolean(st?.strictMode),
          safeSearch: Boolean(st?.safeSearch),
          notifications: Boolean(st?.notifications),
          stayInControl: Boolean(st?.stayInControl),
          isSoundEnabled: Boolean(st?.isSoundEnabled),
          isVoiceEnabled: Boolean(st?.isVoiceEnabled),
          aiInferenceMode: st?.aiInferenceMode || 'prefer_on_device',
          aiCloudModel: st?.aiCloudModel || 'gemini-2.5-flash-lite',
        },
      };
    }

    case 'update_settings': {
      const patches: Partial<Settings> = {};
      const changedKeys: string[] = [];
      const boolKeys: Array<keyof Settings> = [
        'strictMode',
        'safeSearch',
        'notifications',
        'stayInControl',
        'isSoundEnabled',
        'isVoiceEnabled',
      ];
      for (const key of boolKeys) {
        if (typeof args[key] === 'boolean') {
          (patches as any)[key] = args[key];
          changedKeys.push(key);
        }
      }
      if (
        typeof args.aiInferenceMode === 'string' &&
        ['prefer_on_device', 'prefer_in_cloud', 'only_on_device', 'only_in_cloud'].includes(
          args.aiInferenceMode
        )
      ) {
        patches.aiInferenceMode = args.aiInferenceMode as Settings['aiInferenceMode'];
        changedKeys.push('aiInferenceMode');
      }

      if (changedKeys.length === 0) {
        return { summary: 'No valid settings provided', data: { ok: false, error: 'No recognized settings' } };
      }

      ctx.updateSettings(patches);
      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage) {
        const current = await dbService.getSettings();
        chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: { ...current, ...patches } });
      }
      return {
        summary: `Updated settings: ${changedKeys.join(', ')}`,
        data: { ok: true, updated: patches },
      };
    }

    default:
      return {
        summary: `Unknown tool: ${name}`,
        data: { ok: false, error: `Unknown tool ${name}` },
      };
  }
}
