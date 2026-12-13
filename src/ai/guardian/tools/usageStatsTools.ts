import { Schema } from 'firebase/ai';
import { isDomainMatch, normalizeDomain } from '../../../lib/utils';
import type { GuardianToolEnv, GuardianToolSpec } from '../types';
import { resolveEnvFocusHistory, resolveEnvHistory, resolveEnvRules, resolveEnvSites } from './utils';

const SYSTEM_INTERNAL_DOMAINS = new Set(['__media-playing__', '__idle-time__', '__short-videos__']);

const CATEGORY_LABELS: Record<number, string> = {
  0: 'Social Media',
  1: 'Video Streaming',
  2: 'Short-Form Video',
  3: 'Gaming',
  4: 'News',
  5: 'Shopping',
  6: 'Entertainment',
  7: 'Forums & Communities',
  8: 'Messaging & Chat',
  9: 'AI & Chatbots',
  10: 'Adult Content',
  11: 'Gambling & Betting',
  12: 'Dating',
  13: 'Travel & Booking',
  14: 'Other',
};

// Categories considered likely distractions unless rule-exempted
const DISTRACTING_CATEGORY_IDS = new Set([0, 1, 2, 3, 6, 7, 10, 11, 12]);

function toLocalYYYYMMDD(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function buildDateRange(
  period: 'today' | 'week' | 'month' | 'custom',
  now: number,
  startDate?: string,
  endDate?: string
): { dates: string[]; startTs: number; endTs: number } {
  const todayStr = toLocalYYYYMMDD(now);
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  if (period === 'today') {
    return { dates: [todayStr], startTs: todayStart.getTime(), endTs: now };
  }

  if (period === 'week') {
    const dates: string[] = [];
    for (let i = 6; i >= 0; i--) {
      dates.push(toLocalYYYYMMDD(todayStart.getTime() - i * 86_400_000));
    }
    return {
      dates,
      startTs: todayStart.getTime() - 6 * 86_400_000,
      endTs: now,
    };
  }

  if (period === 'month') {
    const dates: string[] = [];
    for (let i = 29; i >= 0; i--) {
      dates.push(toLocalYYYYMMDD(todayStart.getTime() - i * 86_400_000));
    }
    return {
      dates,
      startTs: todayStart.getTime() - 29 * 86_400_000,
      endTs: now,
    };
  }

  // Custom date range
  const startMs = startDate ? new Date(`${startDate}T00:00:00`).getTime() : todayStart.getTime();
  const endMs = endDate ? new Date(`${endDate}T23:59:59`).getTime() : now;
  const clampedStart = Number.isFinite(startMs) ? startMs : todayStart.getTime();
  const clampedEnd = Number.isFinite(endMs) ? Math.max(clampedStart, endMs) : now;
  const dayCount = Math.min(60, Math.max(1, Math.floor((clampedEnd - clampedStart) / 86_400_000) + 1));

  const dates: string[] = [];
  for (let i = 0; i < dayCount; i++) {
    dates.push(toLocalYYYYMMDD(clampedStart + i * 86_400_000));
  }
  return { dates, startTs: clampedStart, endTs: clampedEnd };
}

export const usageStatsTools: GuardianToolSpec[] = [
  {
    name: 'get_usage_stats',
    description:
      'Fetch compact browsing usage stats, top sites, distracting site minutes, short videos watched, and deep work focus minutes for today, week, month, custom dates, or a specific domain.',
    categories: ['stats', 'break'],
    riskLevel: 'read_only',
    localSignature:
      'get_usage_stats(period?: "today"|"week"|"month"|"custom", domain?: string, startDate?: string, endDate?: string)',
    declaration: {
      name: 'get_usage_stats',
      description:
        'Fetch compact browsing usage statistics (total screen time, distracting time, short videos, top sites, focus time) for today, week, month, custom date range, or a specific domain.',
      parameters: Schema.object({
        properties: {
          period: Schema.enumString({
            enum: ['today', 'week', 'month', 'custom'],
            description: 'One of: today, week, month, custom (defaults to today)',
          }),
          domain: Schema.string({
            description: 'Optional domain filter to inspect usage for a specific site (e.g. youtube.com)',
          }),
          startDate: Schema.string({
            description: 'Optional start date YYYY-MM-DD when period is custom',
          }),
          endDate: Schema.string({
            description: 'Optional end date YYYY-MM-DD when period is custom',
          }),
        },
        optionalProperties: ['period', 'domain', 'startDate', 'endDate'],
      }),
    },
    validateArgs: (raw) => {
      const period = raw.period === undefined ? 'today' : String(raw.period).toLowerCase();
      if (!['today', 'week', 'month', 'custom'].includes(period)) {
        return { ok: false, error: 'period must be one of: today, week, month, custom' };
      }
      const domain =
        typeof raw.domain === 'string' && raw.domain.trim()
          ? normalizeDomain(raw.domain)
          : undefined;
      const startDate = typeof raw.startDate === 'string' ? raw.startDate.trim() : undefined;
      const endDate = typeof raw.endDate === 'string' ? raw.endDate.trim() : undefined;
      if (period === 'custom' && (!startDate || !endDate)) {
        return {
          ok: false,
          error: 'startDate and endDate (YYYY-MM-DD) are required for custom period.',
        };
      }
      return { ok: true, args: { period, domain, startDate, endDate } };
    },
    execute: async (args, env) => {
      const now = env.now ? env.now() : Date.now();
      const period = args.period as 'today' | 'week' | 'month' | 'custom';
      const todayStr = toLocalYYYYMMDD(now);
      const { dates, startTs, endTs } = buildDateRange(period, now, args.startDate, args.endDate);

      const [sites, history, rules, focusHistory] = await Promise.all([
        resolveEnvSites(env),
        resolveEnvHistory(env),
        resolveEnvRules(env),
        resolveEnvFocusHistory(env),
      ]);
      const domainSeconds = new Map<string, number>();

      let shortVideosToday = 0;
      for (const s of sites) {
        if (s.domain === '__short-videos__') {
          shortVideosToday = Number(s.shortVideosCount) || 0;
        }
      }

      for (const date of dates) {
        const entry = history.find((h) => h.date === date);
        if (entry?.sites) {
          for (const item of entry.sites) {
            if (SYSTEM_INTERNAL_DOMAINS.has(item.domain)) continue;
            domainSeconds.set(
              item.domain,
              (domainSeconds.get(item.domain) || 0) + (Number(item.time) || 0)
            );
          }
        }
        if (date === todayStr) {
          for (const s of sites) {
            if (SYSTEM_INTERNAL_DOMAINS.has(s.domain)) continue;
            const secs = Number(s.timeSpentToday) || 0;
            if (secs > 0) {
              domainSeconds.set(s.domain, (domainSeconds.get(s.domain) || 0) + secs);
            }
          }
        }
      }

      const entries = Array.from(domainSeconds.entries())
        .filter(([, secs]) => secs > 0)
        .sort((a, b) => b[1] - a[1]);

      const totalBrowsingSeconds = entries.reduce((acc, [, secs]) => acc + secs, 0);

      // Classify distracting vs general using category lookup + active rules
      let distractingSeconds = 0;
      const topDistractingSites: Array<{ domain: string; minutes: number; category?: string }> = [];
      const topSites: Array<{ domain: string; minutes: number; category?: string }> = [];

      const topSubset = entries.slice(0, 12);
      for (const [dom, secs] of topSubset) {
        let catIndex: number | undefined;
        if (env.getCategory) {
          try {
            catIndex = await env.getCategory(dom);
          } catch {
            catIndex = undefined;
          }
        }
        const matchedRule = rules.some(
          (r) => r.isEnabled && r.websites.some((w) => isDomainMatch(w, dom))
        );
        const siteRecord = sites.find((s) => isDomainMatch(s.domain, dom));
        const isDistracting =
          Boolean(matchedRule) ||
          Boolean(siteRecord?.isPermanentlyBlocked) ||
          (catIndex !== undefined && DISTRACTING_CATEGORY_IDS.has(catIndex));

        const categoryName = catIndex !== undefined ? CATEGORY_LABELS[catIndex] : undefined;
        const mins = Math.round(secs / 60);

        if (topSites.length < 6 && mins > 0) {
          topSites.push({ domain: dom, minutes: mins, ...(categoryName ? { category: categoryName } : {}) });
        }
        if (isDistracting) {
          distractingSeconds += secs;
          if (topDistractingSites.length < 4 && mins > 0) {
            topDistractingSites.push({
              domain: dom,
              minutes: mins,
              ...(categoryName ? { category: categoryName } : {}),
            });
          }
        }
      }

      // Add remaining lower-rank sites beyond top 12 if tracked as rules
      for (const [dom, secs] of entries.slice(12)) {
        const matchedRule = rules.some(
          (r) => r.isEnabled && r.websites.some((w) => isDomainMatch(w, dom))
        );
        if (matchedRule) {
          distractingSeconds += secs;
        }
      }

      const focusMatches = focusHistory.filter(
        (h) => (h.startTime || 0) >= startTs && (h.startTime || 0) <= endTs
      );
      const focusMinutes = Math.round(
        focusMatches.reduce((acc, h) => acc + Math.max(0, Number(h.duration) || 0), 0) / 60
      );

      let siteDetails: Record<string, any> | undefined;
      if (args.domain) {
        const target = args.domain as string;
        const matchedEntries = entries.filter(([d]) => isDomainMatch(target, d));
        const siteSecs = matchedEntries.reduce((acc, [, s]) => acc + s, 0);
        const catIndex = env.getCategory ? await env.getCategory(target).catch(() => undefined) : undefined;
        const siteObj = sites.find((s) => isDomainMatch(s.domain, target));
        const isBlockedOrLimited =
          Boolean(siteObj?.isPermanentlyBlocked) ||
          rules.some((r) => r.isEnabled && r.websites.some((w) => isDomainMatch(w, target)));

        siteDetails = {
          domain: target,
          minutesInPeriod: Math.round(siteSecs / 60),
          dailyAverageMinutes: Math.round(siteSecs / 60 / Math.max(1, dates.length)),
          category: catIndex !== undefined ? CATEGORY_LABELS[catIndex] : 'Uncategorized',
          hasActiveRuleOrBlock: isBlockedOrLimited,
        };
      }

      const totalBrowsingMinutes = Math.round(totalBrowsingSeconds / 60);
      const distractingMinutes = Math.round(distractingSeconds / 60);

      return {
        summary: args.domain
          ? `Checked ${args.domain} (${siteDetails?.minutesInPeriod ?? 0}m in ${period})`
          : `Checked ${period} stats (${totalBrowsingMinutes}m browsing, ${focusMinutes}m focus)`,
        data: {
          period,
          daysCovered: dates.length,
          totalBrowsingMinutes,
          distractingMinutes,
          focusMinutes,
          focusSessionsCount: focusMatches.length,
          ...(period === 'today' ? { shortVideosToday } : {}),
          topSites,
          topDistractingSites,
          ...(siteDetails ? { siteDetails } : {}),
        },
      };
    },
  },
];
