import { Schema } from 'firebase/ai';
import type { GuardianToolSpec } from '../types';
import { coerceInt, extractDomainFromInput, resolveEnvRules } from './utils';

const VALID_OPERATIONS = new Set(['block', 'unblock', 'set_daily_limit', 'remove_daily_limit']);

export const rulesTools: GuardianToolSpec[] = [
  {
    name: 'get_blocking_rules',
    description:
      'List all configured website blocking rules and daily usage time limits (domains, rule type, limit minutes, strict mode, enabled state).',
    categories: ['rules'],
    riskLevel: 'read_only',
    localSignature: 'get_blocking_rules()',
    declaration: {
      name: 'get_blocking_rules',
      description: 'List configured website blocking rules and daily time limits.',
    },
    validateArgs: () => ({ ok: true, args: {} }),
    execute: async (_args, env) => {
      const rules = await resolveEnvRules(env);
      const todayIdx = new Date(env.now ? env.now() : Date.now()).getDay();
      const compact = rules.map((r) => {
        const limitSec = r.methods?.dailyLimits?.[todayIdx];
        return {
          id: r.id,
          name: r.name,
          websites: r.websites,
          blockNow: Boolean(r.methods?.blockNow),
          dailyLimitMinutes: typeof limitSec === 'number' && limitSec > 0 ? Math.round(limitSec / 60) : null,
          passwordProtected: Boolean(r.behavior?.password),
          isEnabled: Boolean(r.isEnabled),
        };
      });
      return {
        summary: `Found ${compact.length} blocking/limit rule(s)`,
        data: {
          ok: true,
          count: compact.length,
          rules: compact,
        },
      };
    },
  },
  {
    name: 'manage_site_rule',
    description:
      'Add, remove, or update permanent website blocking rules or daily time limits (works even outside focus sessions). Use operation="block", "unblock", "set_daily_limit", or "remove_daily_limit".',
    categories: ['rules'],
    riskLevel: 'consequential',
    localSignature:
      'manage_site_rule(operation: "block"|"unblock"|"set_daily_limit"|"remove_daily_limit", target: string, dailyLimitMinutes?: number)',
    declaration: {
      name: 'manage_site_rule',
      description:
        'Permanently block a website, remove a block rule, or set/remove a daily usage limit on a domain.',
      parameters: Schema.object({
        properties: {
          operation: Schema.enumString({
            enum: ['block', 'unblock', 'set_daily_limit', 'remove_daily_limit'],
            description: 'One of: block, unblock, set_daily_limit, remove_daily_limit',
          }),
          target: Schema.string({
            description: 'Domain or URL to manage, e.g. instagram.com, youtube.com',
          }),
          dailyLimitMinutes: Schema.integer({
            description: 'Required for set_daily_limit: allowed daily minutes (1 to 600)',
          }),
        },
        optionalProperties: ['dailyLimitMinutes'],
      }),
    },
    validateArgs: (raw) => {
      const op = typeof raw.operation === 'string' ? raw.operation.trim().toLowerCase() : '';
      if (!VALID_OPERATIONS.has(op)) {
        return {
          ok: false,
          error: 'operation must be one of: block, unblock, set_daily_limit, remove_daily_limit.',
        };
      }
      const target = extractDomainFromInput(raw.target, raw.url);
      if (!target) {
        return { ok: false, error: 'A valid target domain (e.g. youtube.com) is required.' };
      }

      let dailyLimitMinutes: number | undefined;
      if (op === 'set_daily_limit') {
        dailyLimitMinutes = coerceInt(raw.dailyLimitMinutes ?? raw.minutes ?? raw.limitMinutes, 1, 600);
        if (dailyLimitMinutes === undefined) {
          return {
            ok: false,
            error: 'dailyLimitMinutes (1 to 600) is required when operation="set_daily_limit".',
          };
        }
      }

      return {
        ok: true,
        args: {
          operation: op as 'block' | 'unblock' | 'set_daily_limit' | 'remove_daily_limit',
          target,
          dailyLimitMinutes,
        },
      };
    },
    requiresConfirmation: (args, env) => {
      const isWeakening = args.operation === 'unblock' || args.operation === 'remove_daily_limit';
      if (!isWeakening) return null;

      const globalStrict = Boolean(
        env.guardianSession?.strictMode ?? env.focusSession?.strictMode ?? env.settings?.strictMode
      );
      const matchingStrictRule = (env.rules || []).some(
        (r) =>
          r.isEnabled &&
          Boolean(r.behavior?.password) &&
          r.websites.some(
            (w) => w.toLowerCase().includes(args.target) || args.target.includes(w.toLowerCase())
          )
      );

      if (globalStrict || matchingStrictRule) {
        return {
          kind: 'guardrail',
          title: `Confirm ${args.operation === 'unblock' ? 'unblocking' : 'removing limit for'} ${args.target}`,
          summary: `${matchingStrictRule ? 'This rule is password-locked.' : 'Strict Mode is active.'} Confirm relaxing permanent protection on ${args.target}.`,
          meta: [globalStrict ? 'Strict Mode ON' : 'Protected Rule', args.target],
          primaryLabel: 'Confirm change',
          secondaryLabel: 'Keep rule',
          pendingTool: {
            name: 'manage_site_rule',
            args,
          },
        };
      }
      return null;
    },
    execute: async (args, env) => {
      if (!env.onManageSiteRule) {
        return {
          summary: 'Rule management unavailable',
          data: { ok: false, error: 'Site rule handler is not connected in this context.' },
        };
      }
      const res = await env.onManageSiteRule({
        operation: args.operation,
        target: args.target,
        dailyLimitMinutes: args.dailyLimitMinutes,
        strictMode: Boolean(env.settings?.strictMode),
      });
      return {
        summary: res.message,
        data: {
          ok: res.ok,
          operation: args.operation,
          target: args.target,
          dailyLimitMinutes: args.dailyLimitMinutes ?? null,
          message: res.message,
        },
      };
    },
  },
];
