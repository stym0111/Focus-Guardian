import { isDomainMatch } from '../lib/utils';
import type { GuardianDecisionRecord } from '../types';

export type SessionVerdictsMap = Record<string, Record<string, GuardianDecisionRecord>>;

export const DEFAULT_VERDICT_TTL_MS = 30 * 60_000; // 30 minutes
export const MAX_CACHE_ENTRIES_PER_SESSION = 150;

export interface FingerprintLookupInput {
  contentFingerprint?: string;
  titleFingerprint?: string;
}

/**
 * Looks up a cached AI1 verdict or explicit override for a given session, URL key,
 * domain, and content/title fingerprint.
 *
 * Cache miss occurs when:
 * - No matching record exists in the current session
 * - Cached decision is Wait & Watch (`1`) — never cached indefinitely
 * - Record has expired (`expiresAt <= now`)
 * - Page title or content fingerprint changed materially since evaluation (for AI verdicts)
 * - `forceRecheck` is true (unless an explicit non-expired manual override exists)
 */
export function lookupCachedDecision(
  verdictsMap: SessionVerdictsMap,
  sessionId: string,
  urlKey: string,
  domain: string,
  fingerprintOrInput: string | FingerprintLookupInput,
  now: number = Date.now(),
  forceRecheck: boolean = false
): GuardianDecisionRecord | null {
  const sessionVerdicts = verdictsMap?.[sessionId];
  if (!sessionVerdicts) return null;

  const contentFingerprint =
    typeof fingerprintOrInput === 'string'
      ? fingerprintOrInput
      : fingerprintOrInput.contentFingerprint || '';
  const titleFingerprint =
    typeof fingerprintOrInput === 'string'
      ? ''
      : fingerprintOrInput.titleFingerprint || '';

  // 1. Check domain-level override first (exact key, then subdomain/parent match)
  const domainKey = `domain::${domain.toLowerCase()}`;
  let domainOverride = sessionVerdicts[domainKey];
  if (!domainOverride) {
    domainOverride = Object.entries(sessionVerdicts).find(
      ([k, v]) =>
        k.startsWith('domain::') &&
        v?.source === 'override' &&
        isDomainMatch(v.domain, domain)
    )?.[1];
  }
  if (domainOverride) {
    const notExpired = !domainOverride.expiresAt || domainOverride.expiresAt > now;
    if (notExpired && domainOverride.verdict !== 1) {
      return domainOverride;
    }
  }

  // 2. Check normalized URL record
  const cached = sessionVerdicts[urlKey];
  if (!cached) return null;

  const isOverride = cached.source === 'override';
  if (forceRecheck && !isOverride) {
    return null;
  }

  // Wait & Watch (1) must never be served as a long-lived cache hit
  if (cached.verdict === 1) {
    return null;
  }

  // TTL check
  if (cached.expiresAt && cached.expiresAt <= now) {
    return null;
  }

  // Dual-fingerprint invalidation for AI verdicts:
  // - Always reject if the title itself changed meaningfully
  // - Reject if detailed content is present on both sides and changed
  // - Never falsely miss when a lightweight check (title-only) looks up a Stage-2 record
  if (!isOverride) {
    if (cached.titleFingerprint && titleFingerprint && cached.titleFingerprint !== titleFingerprint) {
      return null;
    }
    if (
      cached.contentFingerprint &&
      contentFingerprint &&
      cached.contentFingerprint !== contentFingerprint
    ) {
      return null;
    }
  }

  return cached;
}

/**
 * Stores a decision in the session-scoped cache, enforcing TTL and bounded LRU size,
 * and pruning stale prior sessions to prevent storage bloat.
 */
export function storeCachedDecision(
  verdictsMap: SessionVerdictsMap,
  sessionId: string,
  record: GuardianDecisionRecord,
  options?: {
    ttlMs?: number;
    maxEntries?: number;
    now?: number;
  }
): SessionVerdictsMap {
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_VERDICT_TTL_MS;
  const maxEntries = options?.maxEntries ?? MAX_CACHE_ENTRIES_PER_SESSION;

  const existingSession = { ...(verdictsMap?.[sessionId] || {}) };

  // Never persistently cache Wait & Watch (1); remove any previous entry for this key
  if (record.verdict === 1) {
    delete existingSession[record.urlKey];
    return { [sessionId]: existingSession };
  }

  const nextRecord: GuardianDecisionRecord = {
    ...record,
    expiresAt:
      record.expiresAt ??
      (record.source === 'override' ? undefined : (record.decidedAt || now) + ttlMs),
  };

  existingSession[record.urlKey] = nextRecord;

  // Prune expired entries first
  for (const [k, v] of Object.entries(existingSession)) {
    if (v.expiresAt && v.expiresAt <= now) {
      delete existingSession[k];
    }
  }

  // Enforce bounded size cap (preserve overrides first, evict oldest AI entries)
  const keys = Object.keys(existingSession);
  if (keys.length > maxEntries) {
    const evictable = keys
      .filter((k) => existingSession[k]?.source !== 'override' && k !== record.urlKey)
      .sort((a, b) => (existingSession[a]?.decidedAt || 0) - (existingSession[b]?.decidedAt || 0));

    let excess = keys.length - maxEntries;
    for (const k of evictable) {
      if (excess <= 0) break;
      delete existingSession[k];
      excess--;
    }
  }

  // Scope storage cleanly to the active session
  return {
    [sessionId]: existingSession,
  };
}
