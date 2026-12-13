import { Schema } from 'firebase/ai';
import type { GuardianToolEnv, GuardianToolSpec } from '../types';
import { resolveEnvFocusHistory } from './utils';

function resolveNow(env: GuardianToolEnv): number {
  return env.now ? env.now() : Date.now();
}

function getEffectiveActiveSession(env: GuardianToolEnv, now: number) {
  const gs = env.guardianSession;
  const fs = env.focusSession;

  const isBreak = Boolean(
    (gs?.breakUntil && gs.breakUntil > now) ||
      (fs?.isActive && fs?.isBreak && (!fs.endTime || fs.endTime > now))
  );
  const breakEndsAt =
    gs?.breakUntil && gs.breakUntil > now
      ? gs.breakUntil
      : fs?.isActive && fs?.isBreak && fs.endTime
      ? fs.endTime
      : null;

  if (gs?.isActive && gs.endsAt > now) {
    return {
      isActive: true,
      isBreak,
      breakRemainingMinutes: breakEndsAt ? Math.max(0, Math.ceil((breakEndsAt - now) / 60_000)) : 0,
      id: gs.id,
      goal: gs.goal,
      startedAt: gs.startedAt,
      endsAt: gs.endsAt,
      durationMinutes: gs.durationMinutes,
      remainingMinutes: Math.max(0, Math.ceil((gs.endsAt - now) / 60_000)),
      elapsedMinutes: Math.max(0, Math.floor((now - gs.startedAt) / 60_000)),
      strictMode: Boolean(gs.strictMode ?? env.settings?.strictMode),
    };
  }

  if (fs?.isActive && !fs.isBreak && (!fs.endTime || fs.endTime > now)) {
    const endsAt = fs.endTime || now + Math.max(0, fs.remainingTime || 0) * 1000;
    const durationMin = Math.max(1, Math.round((fs.duration || 1500) / 60));
    const startedAt = fs.startTime || now;
    return {
      isActive: true,
      isBreak,
      breakRemainingMinutes: breakEndsAt ? Math.max(0, Math.ceil((breakEndsAt - now) / 60_000)) : 0,
      id: fs.sessionId || `fs_${startedAt}`,
      goal: (fs.task || '').trim() || 'Deep Work Focus',
      startedAt,
      endsAt,
      durationMinutes: durationMin,
      remainingMinutes: Math.max(0, Math.ceil((endsAt - now) / 60_000)),
      elapsedMinutes: Math.max(0, Math.floor((now - startedAt) / 60_000)),
      strictMode: Boolean(fs.strictMode ?? env.settings?.strictMode),
    };
  }

  return {
    isActive: false,
    isBreak,
    breakRemainingMinutes: breakEndsAt ? Math.max(0, Math.ceil((breakEndsAt - now) / 60_000)) : 0,
    id: null,
    goal: null,
    startedAt: null,
    endsAt: null,
    durationMinutes: 0,
    remainingMinutes: 0,
    elapsedMinutes: 0,
    strictMode: Boolean(env.settings?.strictMode),
  };
}

export const focusTools: GuardianToolSpec[] = [
  {
    name: 'get_focus_status',
    description:
      'Get current focus session status, active goal, elapsed/remaining minutes, strict mode, break state, and Stay in Control status.',
    categories: ['focus', 'appeal', 'break'],
    riskLevel: 'read_only',
    localSignature: 'get_focus_status()',
    declaration: {
      name: 'get_focus_status',
      description:
        'Get current focus session status, active goal, remaining minutes, strict mode, break state, and Stay in Control setting.',
    },
    validateArgs: () => ({ ok: true, args: {} }),
    execute: async (_args, env) => {
      const now = resolveNow(env);
      const status = getEffectiveActiveSession(env, now);
      return {
        summary: status.isActive
          ? `Active session: "${status.goal}" (${status.remainingMinutes}m left)`
          : status.isBreak
          ? `On break (${status.breakRemainingMinutes}m left)`
          : 'No active focus session',
        data: {
          hasActiveSession: status.isActive,
          goal: status.goal,
          remainingMinutes: status.remainingMinutes,
          elapsedMinutes: status.elapsedMinutes,
          plannedMinutes: status.durationMinutes,
          strictMode: status.strictMode,
          stayInControl: Boolean(env.settings?.stayInControl),
          isOnBreak: status.isBreak,
          breakRemainingMinutes: status.breakRemainingMinutes,
        },
      };
    },
  },
  {
    name: 'get_focus_history',
    description:
      'Fetch completed and partial deep work / focus sessions for today, this week, or all recorded history.',
    categories: ['focus', 'stats'],
    riskLevel: 'read_only',
    localSignature: 'get_focus_history(period?: "today"|"week"|"all")',
    declaration: {
      name: 'get_focus_history',
      description:
        'Fetch focus session history and completed focus minutes for today, this week, or all time.',
      parameters: Schema.object({
        properties: {
          period: Schema.enumString({
            enum: ['today', 'week', 'all'],
            description: 'One of: today, week, all (defaults to week)',
          }),
        },
        optionalProperties: ['period'],
      }),
    },
    validateArgs: (raw) => {
      const period = raw.period === undefined ? 'week' : String(raw.period).toLowerCase();
      if (!['today', 'week', 'all'].includes(period)) {
        return { ok: false, error: 'period must be one of: today, week, all' };
      }
      return { ok: true, args: { period } };
    },
    execute: async (args, env) => {
      const now = resolveNow(env);
      const period = args.period as 'today' | 'week' | 'all';
      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const cutoff =
        period === 'today'
          ? todayStart.getTime()
          : period === 'week'
          ? todayStart.getTime() - 6 * 86_400_000
          : 0;

      const focusHistory = await resolveEnvFocusHistory(env);
      const filtered = [...focusHistory]
        .filter((h) => (h.startTime || 0) >= cutoff)
        .sort((a, b) => (b.startTime || 0) - (a.startTime || 0));

      const totalMinutes = Math.round(
        filtered.reduce((acc, h) => acc + Math.max(0, Number(h.duration) || 0), 0) / 60
      );
      const completedCount = filtered.filter((h) => Boolean(h.completed)).length;
      const recent = filtered.slice(0, 6).map((h) => ({
        goal: h.task || 'Focus Session',
        minutes: Math.round((Number(h.duration) || 0) / 60),
        targetMinutes: Math.round((Number(h.targetDuration) || 0) / 60),
        completed: Boolean(h.completed),
        date: new Date(h.startTime).toISOString().slice(0, 10),
      }));

      return {
        summary: `Focus history (${period}): ${filtered.length} sessions, ${totalMinutes}m total`,
        data: {
          period,
          sessionsCount: filtered.length,
          completedCount,
          totalFocusMinutes: totalMinutes,
          recentSessions: recent,
        },
      };
    },
  },
  {
    name: 'start_focus_session',
    description:
      'Start a new Focus Guardian / Deep Work session with a specific goal, duration (5-240 min), and optional strictMode.',
    categories: ['focus'],
    riskLevel: 'reversible',
    localSignature: 'start_focus_session(goal: string, durationMinutes: number, strictMode?: boolean)',
    declaration: {
      name: 'start_focus_session',
      description:
        'Start a new focus session with a clear task goal, duration in minutes (5 to 240), and optional strictMode boolean.',
      parameters: Schema.object({
        properties: {
          goal: Schema.string({ description: 'Specific single task goal for the focus session' }),
          durationMinutes: Schema.integer({ description: 'Duration in minutes (5 to 240)' }),
          strictMode: Schema.boolean({
            description: 'Optional strict mode lock for this session',
          }),
        },
        optionalProperties: ['strictMode'],
      }),
    },
    validateArgs: (raw) => {
      const goal = typeof raw.goal === 'string' ? raw.goal.trim().slice(0, 200) : '';
      if (!goal) {
        return { ok: false, error: 'A non-empty focus goal is required.' };
      }
      const durationNum = Number(raw.durationMinutes);
      if (!Number.isFinite(durationNum) || durationNum < 1 || durationNum > 240) {
        return { ok: false, error: 'durationMinutes must be between 1 and 240.' };
      }
      const durationMinutes = Math.round(durationNum);
      const strictMode = typeof raw.strictMode === 'boolean' ? raw.strictMode : undefined;
      return { ok: true, args: { goal, durationMinutes, strictMode } };
    },
    execute: async (args, env) => {
      const now = resolveNow(env);
      const active = getEffectiveActiveSession(env, now);
      if (active.isActive) {
        return {
          summary: 'Session already active',
          data: {
            ok: false,
            error: `A session is already active ("${active.goal}", ${active.remainingMinutes}m left). Update its goal, extend it, or end it first.`,
          },
        };
      }
      const strictMode =
        args.strictMode !== undefined
          ? Boolean(args.strictMode)
          : Boolean(env.settings?.strictMode);
      await env.onStartGuardianSession(args.goal, args.durationMinutes, strictMode);
      return {
        summary: `Started ${args.durationMinutes}m session: "${args.goal.slice(0, 42)}"`,
        data: {
          ok: true,
          goal: args.goal,
          durationMinutes: args.durationMinutes,
          strictMode,
        },
      };
    },
  },
  {
    name: 'extend_focus_session',
    description: 'Extend the currently active focus session by 1 to 180 additional minutes.',
    categories: ['focus'],
    riskLevel: 'reversible',
    localSignature: 'extend_focus_session(minutes: number)',
    declaration: {
      name: 'extend_focus_session',
      description: 'Add 1 to 180 minutes to the currently active focus session.',
      parameters: Schema.object({
        properties: {
          minutes: Schema.integer({ description: 'Additional minutes to add (1 to 180)' }),
        },
      }),
    },
    validateArgs: (raw) => {
      const num = Number(raw.minutes ?? raw.additionalMinutes);
      if (!Number.isFinite(num) || num < 1 || num > 180) {
        return { ok: false, error: 'minutes must be between 1 and 180.' };
      }
      return { ok: true, args: { minutes: Math.round(num) } };
    },
    execute: async (args, env) => {
      const now = resolveNow(env);
      const active = getEffectiveActiveSession(env, now);
      if (!active.isActive) {
        return {
          summary: 'No active session to extend',
          data: { ok: false, error: 'There is no active focus session right now.' },
        };
      }
      if (!env.onExtendGuardianSession) {
        return {
          summary: 'Extend unavailable',
          data: { ok: false, error: 'Session extension handler is not connected.' },
        };
      }
      await env.onExtendGuardianSession(args.minutes);
      return {
        summary: `Extended focus session by ${args.minutes} minutes`,
        data: {
          ok: true,
          addedMinutes: args.minutes,
          newRemainingMinutes: active.remainingMinutes + args.minutes,
        },
      };
    },
  },
  {
    name: 'update_focus_goal',
    description: 'Update the active focus session goal when the user shifts to a legitimate new task.',
    categories: ['focus'],
    riskLevel: 'reversible',
    localSignature: 'update_focus_goal(goal: string)',
    declaration: {
      name: 'update_focus_goal',
      description: 'Update the goal of the currently active focus session.',
      parameters: Schema.object({
        properties: {
          goal: Schema.string({ description: 'Updated focus task goal' }),
        },
      }),
    },
    validateArgs: (raw) => {
      const goal = typeof raw.goal === 'string' ? raw.goal.trim().slice(0, 200) : '';
      if (!goal) {
        return { ok: false, error: 'A non-empty updated goal is required.' };
      }
      return { ok: true, args: { goal } };
    },
    execute: async (args, env) => {
      const now = resolveNow(env);
      const active = getEffectiveActiveSession(env, now);
      if (!active.isActive) {
        return {
          summary: 'No active session to update',
          data: { ok: false, error: 'No focus session is currently active.' },
        };
      }
      if (!env.onUpdateGuardianGoal) {
        return {
          summary: 'Goal update unavailable',
          data: { ok: false, error: 'Goal update handler is not connected.' },
        };
      }
      await env.onUpdateGuardianGoal(args.goal);
      return {
        summary: `Updated focus goal to "${args.goal.slice(0, 42)}"`,
        data: { ok: true, goal: args.goal, remainingMinutes: active.remainingMinutes },
      };
    },
  },
  {
    name: 'end_focus_session',
    description:
      'End the currently active focus session. Under Strict Mode, ending early requires explicit user confirmation.',
    categories: ['focus'],
    riskLevel: 'consequential',
    localSignature: 'end_focus_session(reason?: string)',
    declaration: {
      name: 'end_focus_session',
      description:
        'End the currently active focus session. Requires explicit confirmation when Strict Mode is enabled.',
      parameters: Schema.object({
        properties: {
          reason: Schema.string({ description: 'Optional reason for ending the session' }),
        },
        optionalProperties: ['reason'],
      }),
    },
    validateArgs: (raw) => ({
      ok: true,
      args: {
        reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 200) : '',
      },
    }),
    requiresConfirmation: (args, env) => {
      const now = resolveNow(env);
      const active = getEffectiveActiveSession(env, now);
      if (!active.isActive) return null;
      if (!active.strictMode) return null;
      return {
        kind: 'session',
        title: 'Confirm ending Strict Mode session',
        summary: `Stop "${active.goal}" early (${active.remainingMinutes}m remaining).`,
        meta: ['Strict Mode ON', `${active.remainingMinutes}m left`],
        primaryLabel: 'End session',
        secondaryLabel: 'Keep focusing',
        pendingTool: {
          name: 'end_focus_session',
          args: { reason: args.reason || 'Confirmed by user' },
        },
      };
    },
    execute: async (args, env) => {
      const now = resolveNow(env);
      const active = getEffectiveActiveSession(env, now);
      if (!active.isActive) {
        return {
          summary: 'No active session to end',
          data: { ok: false, error: 'No focus session is currently active.' },
        };
      }
      await env.onEndGuardianSession();
      return {
        summary: 'Ended current focus session',
        data: { ok: true, ended: true, previousGoal: active.goal, reason: args.reason || '' },
      };
    },
  },
];
