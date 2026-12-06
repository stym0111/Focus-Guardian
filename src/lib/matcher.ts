import { normalizeDomain } from './urlUtils';

/**
 * Normalizes a URL and a pattern for matching.
 * Supports basic *, **, and prefix/suffix matching.
 */
export function isUrlMatch(pattern: string, urlStr: string): boolean {
  if (!pattern || !urlStr) return false;
  
  let urlObj: URL;
  try {
    urlObj = new URL(urlStr);
  } catch (e) {
    return false;
  }

  // Handle relative paths in patterns (e.g., "/inbox")
  if (pattern.startsWith('/')) {
    pattern = urlObj.hostname + pattern;
  }

  // If pattern has no slash (except protocol), treat it as domain match
  const hasPath = pattern.replace(/^[a-z*]+:\/\//, '').includes('/');
  
  if (!hasPath) {
    // Fallback to domain match if it's just a domain
    const targetDomain = normalizeDomain(pattern);
    const activeDomain = urlObj.hostname.replace(/^www\./, '');
    
    if (targetDomain === activeDomain) return true;
    
    // Pattern might contain wildcards in domain
    const escapedT = targetDomain.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    try {
      if (new RegExp('^' + escapedT + '$').test(activeDomain)) return true;
    } catch(e) {}
    
    return false;
  }

  // Full URL matching
  let normUrl = urlStr;
  let normPattern = pattern;

  // Strip query parameters and hash fragments to prevent path bypass
  const queryIndexUrl = normUrl.indexOf('?');
  if (queryIndexUrl !== -1) normUrl = normUrl.substring(0, queryIndexUrl);
  const hashIndexUrl = normUrl.indexOf('#');
  if (hashIndexUrl !== -1) normUrl = normUrl.substring(0, hashIndexUrl);

  const queryIndexPattern = normPattern.indexOf('?');
  if (queryIndexPattern !== -1) normPattern = normPattern.substring(0, queryIndexPattern);
  const hashIndexPattern = normPattern.indexOf('#');
  if (hashIndexPattern !== -1) normPattern = normPattern.substring(0, hashIndexPattern);

  // Remove protocol
  normUrl = normUrl.replace(/^[a-z]+:\/\//i, '');
  normPattern = normPattern.replace(/^[a-z*]+:\/\//i, '');

  // Handle www.
  normUrl = normUrl.replace(/^www\./i, '');
  normPattern = normPattern.replace(/^www\./i, '');

  // Handle trailing slashes
  if (normUrl.endsWith('/')) normUrl = normUrl.slice(0, -1);
  if (normPattern.endsWith('/')) normPattern = normPattern.slice(0, -1);

  let endsWithDoubleStar = false;
  let endsWithSingleStar = false;
  if (normPattern.endsWith('/**')) {
    endsWithDoubleStar = true;
    normPattern = normPattern.slice(0, -3);
  } else if (normPattern.endsWith('/*')) {
    endsWithSingleStar = true;
    normPattern = normPattern.slice(0, -2);
  }

  // Convert pattern to RegExp
  // * matches any character except '/'
  // ** matches any character including '/'
  let rxString = normPattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // escape special characters
    .replace(/\\\*\\\*/g, '.*')            // ** -> .*
    .replace(/\\\*/g, '[^/]*');            // * -> [^/]*

  if (endsWithDoubleStar) {
    rxString += '(?:/.*)?';
  } else if (endsWithSingleStar) {
    rxString += '(?:/[^/]*)?';
  }

  try {
    const rx = new RegExp('^' + rxString + '$', 'i');
    return rx.test(normUrl);
  } catch(e) {
    return false;
  }
}

/**
 * Determines if a given URL is blocked based on a list of block patterns and allow patterns.
 * Allowlist always overrides Blocklist.
 */
export function checkUrlAccess(url: string, blockedPatterns: string[], allowedPatterns: string[]): { isBlocked: boolean; reason?: 'allowlist' | 'blocklist' | 'none' } {
  // First check allowlist
  for (const allowPattern of allowedPatterns) {
    if (isUrlMatch(allowPattern, url)) {
      return { isBlocked: false, reason: 'allowlist' };
    }
  }

  // Then check blocklist
  for (const blockPattern of blockedPatterns) {
    if (isUrlMatch(blockPattern, url)) {
      return { isBlocked: true, reason: 'blocklist' };
    }
  }

  return { isBlocked: false, reason: 'none' };
}
