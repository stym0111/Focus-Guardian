import { Schema } from 'firebase/ai';
import { normalizeDomain } from '../../../lib/utils';
import type { GuardianToolSpec } from '../types';

function cleanDomainInput(rawDomain: unknown): string {
  if (typeof rawDomain !== 'string') return '';
  return normalizeDomain(rawDomain.trim());
}

export const appealTools: GuardianToolSpec[] = [
  {
    name: 'get_pending_appeal_context',
    description:
      'Read the active site appeal context (URL, domain, page title, excerpt, focus goal, and strict mode) if an appeal was handed off.',
    categories: ['appeal', 'focus'],
    riskLevel: 'read_only',
    localSignature: 'get_pending_appeal_context()',
    declaration: {
      name: 'get_pending_appeal_context',
      description: 'Read details of the current site appeal handed off from the blocking overlay.',
      parameters: Schema.object({ properties: {} }),
    },
    validateArgs: () => ({ ok: true, args: {} }),
    execute: async (_args, env) => {
      const a = env.pendingAppeal;
      if (!a) {
        return {
          summary: 'No pending site appeal',
          data: { hasPendingAppeal: false },
        };
      }
      return {
        summary: `Pending appeal for ${a.domain}`,
        data: {
          hasPendingAppeal: true,
          domain: a.domain,
          url: a.url,
          title: a.title,
          snippet: (a.snippet || '').slice(0, 320),
          goal: a.goal || env.guardianSession?.goal || env.focusSession?.task || '',
          strictMode: Boolean(a.strictMode ?? env.settings?.strictMode),
          reasonFromClassifier: a.reason || '',
        },
      };
    },
  },
  {
    name: 'allow_site',
    description:
      'Allow a domain or exact URL for the current focus session (or a bounded number of minutes) and clear its block screen.',
    categories: ['appeal', 'focus'],
    riskLevel: 'reversible',
    localSignature:
      'allow_site(domain: string, durationMinutes?: number, url?: string, reason?: string)',
    declaration: {
      name: 'allow_site',
      description:
        'Allow a domain or exact URL for the active session (or bounded durationMinutes) and dismiss its block overlay.',
      parameters: Schema.object({
        properties: {
          domain: Schema.string({ description: 'Domain to allow, e.g. youtube.com' }),
          url: Schema.string({ description: 'Optional exact URL to scope access narrowly' }),
          durationMinutes: Schema.integer({
            description: 'Optional time-boxed duration in minutes (1 to 240)',
          }),
          reason: Schema.string({ description: 'Clear justification for allowing this site' }),
        },
        required: ['domain'],
      }),
    },
    validateArgs: (raw) => {
      const domain = cleanDomainInput(raw.domain);
      if (!domain || !domain.includes('.')) {
        return { ok: false, error: 'A valid domain (e.g. youtube.com) is required.' };
      }
      let durationMinutes: number | undefined;
      if (raw.durationMinutes !== undefined && raw.durationMinutes !== null) {
        const num = Number(raw.durationMinutes);
        if (!Number.isFinite(num) || num < 1 || num > 240) {
          return { ok: false, error: 'durationMinutes must be between 1 and 240.' };
        }
        durationMinutes = Math.round(num);
      }
      const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined;
      const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 200) : '';
      return { ok: true, args: { domain, url, durationMinutes, reason } };
    },
    requiresConfirmation: (args, env) => {
      const strict = Boolean(
        env.guardianSession?.strictMode ?? env.focusSession?.strictMode ?? env.settings?.strictMode
      );
      // Require confirmation only when Strict Mode is active AND there is no appeal context/duration/reason
      if (strict && !env.pendingAppeal && !args.durationMinutes && !args.reason) {
        return {
          kind: 'exception',
          title: `Allow ${args.domain} during Strict Mode?`,
          summary: 'Strict Mode is active. Confirm granting session-wide access.',
          meta: ['Strict Mode ON', args.domain],
          primaryLabel: 'Grant access',
          secondaryLabel: 'Keep blocked',
          pendingTool: {
            name: 'allow_site',
            args,
          },
        };
      }
      return null;
    },
    execute: async (args, env) => {
      await env.onOverrideSite(
        args.domain,
        args.url,
        true,
        args.durationMinutes,
        args.reason || 'Approved by Guardian AI'
      );
      await env.onResolveAppeal?.('allowed', args.domain);
      return {
        summary: args.durationMinutes
          ? `Allowed ${args.domain} for ${args.durationMinutes} min`
          : `Allowed ${args.domain} for this session`,
        data: {
          ok: true,
          decision: 'allowed',
          domain: args.domain,
          durationMinutes: args.durationMinutes ?? 'session',
        },
      };
    },
  },
  {
    name: 'block_site',
    description:
      'Uphold or apply a strict BLOCK on a domain or URL for the current focus session (never returns Ask/2).',
    categories: ['appeal', 'focus'],
    riskLevel: 'reversible',
    localSignature: 'block_site(domain: string, url?: string, reason?: string)',
    declaration: {
      name: 'block_site',
      description: 'Block a distracting domain or URL for the remainder of the current focus session.',
      parameters: Schema.object({
        properties: {
          domain: Schema.string({ description: 'Domain to block, e.g. x.com' }),
          url: Schema.string({ description: 'Optional exact URL to block' }),
          reason: Schema.string({ description: 'Brief explanation for blocking' }),
        },
        required: ['domain'],
      }),
    },
    validateArgs: (raw) => {
      const domain = cleanDomainInput(raw.domain);
      if (!domain || !domain.includes('.')) {
        return { ok: false, error: 'A valid domain (e.g. x.com) is required.' };
      }
      const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined;
      const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 200) : '';
      return { ok: true, args: { domain, url, reason } };
    },
    execute: async (args, env) => {
      await env.onOverrideSite(
        args.domain,
        args.url,
        false,
        undefined,
        args.reason || 'Blocked by Guardian AI'
      );
      await env.onResolveAppeal?.('blocked', args.domain);
      return {
        summary: `Blocked ${args.domain} for this session`,
        data: {
          ok: true,
          decision: 'blocked',
          domain: args.domain,
        },
      };
    },
  },
  {
    name: 'grant_controlled_break',
    description:
      'Grant a bounded break (1 to 45 minutes) after checking focus/usage stats, temporarily pausing AI blocking.',
    categories: ['break', 'focus'],
    riskLevel: 'reversible',
    localSignature: 'grant_controlled_break(minutes: number, reason?: string)',
    declaration: {
      name: 'grant_controlled_break',
      description:
        'Grant a timed break (1 to 45 minutes) after checking daily usage and focus stats.',
      parameters: Schema.object({
        properties: {
          minutes: Schema.integer({ description: 'Break length in minutes (1 to 45)' }),
          reason: Schema.string({ description: 'Short explanation of the granted break' }),
        },
        required: ['minutes'],
      }),
    },
    validateArgs: (raw) => {
      const num = Number(raw.minutes);
      if (!Number.isFinite(num) || num < 1 || num > 45) {
        return { ok: false, error: 'Break minutes must be between 1 and 45.' };
      }
      const reason =
        typeof raw.reason === 'string' && raw.reason.trim()
          ? raw.reason.trim().slice(0, 180)
          : 'Controlled break';
      return { ok: true, args: { minutes: Math.round(num), reason } };
    },
    requiresConfirmation: (args, env) => {
      const strict = Boolean(
        env.guardianSession?.strictMode ?? env.focusSession?.strictMode ?? env.settings?.strictMode
      );
      if (strict && args.minutes > 20) {
        return {
          kind: 'session',
          title: `Confirm ${args.minutes}-minute break in Strict Mode`,
          summary: `Strict Mode is active. Confirm pausing focus checks for ${args.minutes} minutes.`,
          meta: ['Strict Mode ON', `${args.minutes} min break`],
          primaryLabel: 'Start break',
          secondaryLabel: 'Stay focused',
          pendingTool: {
            name: 'grant_controlled_break',
            args,
          },
        };
      }
      return null;
    },
    execute: async (args, env) => {
      await env.onGrantBreak(args.minutes, args.reason);
      return {
        summary: `Granted ${args.minutes}-minute controlled break`,
        data: {
          ok: true,
          minutes: args.minutes,
          reason: args.reason,
        },
      };
    },
  },
];
