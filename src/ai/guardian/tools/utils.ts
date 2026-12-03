import { getDomainFromUrl, normalizeDomain } from '../../../lib/utils';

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
