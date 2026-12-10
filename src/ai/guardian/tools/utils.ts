import { getDomainFromUrl, normalizeDomain } from '../../../lib/utils';
import type { GuardianToolEnv } from '../types';
import type { FocusHistory, TrackedSite, UsageHistory, UsageRule } from '../../../types';

export async function resolveEnvSites(env: GuardianToolEnv): Promise<TrackedSite[]> {
  if (env.sites && env.sites.length > 0) return env.sites;
  if (env.getSites) {
    const loaded = await env.getSites();
    env.sites = loaded;
    return loaded;
  }
  return env.sites || [];
}

export async function resolveEnvHistory(env: GuardianToolEnv): Promise<UsageHistory[]> {
  if (env.history && env.history.length > 0) return env.history;
  if (env.getHistory) {
    const loaded = await env.getHistory();
    env.history = loaded;
    return loaded;
  }
  return env.history || [];
}

export async function resolveEnvFocusHistory(env: GuardianToolEnv): Promise<FocusHistory[]> {
  if (env.focusHistory && env.focusHistory.length > 0) return env.focusHistory;
  if (env.getFocusHistory) {
    const loaded = await env.getFocusHistory();
    env.focusHistory = loaded;
    return loaded;
  }
  return env.focusHistory || [];
}

export async function resolveEnvRules(env: GuardianToolEnv): Promise<UsageRule[]> {
  if (env.rules && env.rules.length > 0) return env.rules;
  if (env.getRules) {
    const loaded = await env.getRules();
    env.rules = loaded;
    return loaded;
  }
  return env.rules || [];
}

export function coerceBoolean(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'on') return true;
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'no' || trimmed === 'off') return false;
  }
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
  }
  return undefined;
}

export function coerceInt(raw: unknown, min: number, max: number): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) return undefined;
  return rounded;
}

export function coerceFloat(raw: unknown, min: number, max: number): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

export function extractDomainFromInput(domainRaw?: unknown, urlRaw?: unknown): string {
  const fromDomain =
    typeof domainRaw === 'string' && domainRaw.trim()
      ? normalizeDomain(domainRaw.trim())
      : '';
  if (fromDomain && fromDomain.includes('.')) {
    return fromDomain;
  }
  if (typeof urlRaw === 'string' && urlRaw.trim()) {
    const extracted = getDomainFromUrl(urlRaw.trim()) || normalizeDomain(urlRaw.trim());
    if (extracted && extracted.includes('.')) {
      return extracted;
    }
  }
  return '';
}
