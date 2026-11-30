import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Utility for joining tailwind classes in a clean way, handling conflicts
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Normalizes rule domain input from users.
 * E.g., 'https://gemini.google.com' -> 'gemini.google.com'
 * '*://gemini.google.*' -> 'gemini.google.*'
 */
export function normalizeDomain(input: string): string {
  if (!input) return '';
  let normalized = input.trim().toLowerCase();
  
  // Remove protocols like http://, https://, *://
  normalized = normalized.replace(/^([a-z*]+):\/\//, '');
  
  // Remove trailing paths / slashes
  normalized = normalized.split('/')[0];
  
  // Remove www.
  normalized = normalized.replace(/^www\./, '');
  
  return normalized;
}

/**
 * Normalizes redirect URLs to ensure a valid URL with scheme (e.g. 'example.com' -> 'https://example.com')
 */
export function normalizeRedirectUrl(input: string): string {
  if (!input) return '';
  let trimmed = input.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }

  const hasScheme = /^[a-z0-9-+.]+:\/\//i.test(trimmed) || /^about:/i.test(trimmed);
  if (!hasScheme) {
    return `https://${trimmed}`;
  }

  return trimmed;
}

/**
 * Robust domain matching helper.
 * Returns true if the active domain matches or is a subdomain of the target domain.
 */
export function isDomainMatch(target: string, active: string): boolean {
  if (!target || !active) return false;
  
  const t = normalizeDomain(target);
  const a = normalizeDomain(active);
  
  if (t === a || a.endsWith('.' + t)) return true;
  
  // Handle wildcard target like "gemini.google.*" or "*.google.com"
  const escapedT = t.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  try {
    const rx = new RegExp('^' + escapedT + '$');
    if (rx.test(a)) return true;
  } catch(e) {}

  return false;
}

export function getDomainFromUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    if (url.protocol === 'chrome:' || url.protocol === 'chrome-extension:' || url.protocol === 'file:') {
      return 'browser-pages'; // Use a constant if available
    }
    
    let domain = url.hostname.replace('www.', '');
    
    // Handle local PDFs served via http (e.g. local dev servers)
    if (url.pathname.toLowerCase().endsWith('.pdf')) {
      return 'browser-pages';
    }
    
    return domain;
  } catch (e) {
    if (urlStr.startsWith('file://')) return 'browser-pages';
    return null;
  }
}

/**
 * Checks if a scheduled block is currently active, fully supporting overnight schedules.
 */
export function isScheduleActiveNow(
  s: { isActive: boolean; startTime: string; endTime: string; days: number[] },
  currentDay: number,
  currentTime: string
): boolean {
  if (!s.isActive) return false;

  // Handles overnight schedules (e.g. "22:00" to "06:00")
  if (s.startTime > s.endTime) {
    // 1. Morning part of yesterday's overnight cycle
    if (currentTime <= s.endTime) {
      const yesterday = (currentDay + 6) % 7;
      return s.days.includes(yesterday);
    }
    // 2. Evening part of today's overnight cycle
    if (currentTime >= s.startTime) {
      return s.days.includes(currentDay);
    }
    return false;
  } else {
    // Standard same-day schedules (e.g., "09:00" to "17:00")
    return s.days.includes(currentDay) && currentTime >= s.startTime && currentTime <= s.endTime;
  }
}

export const DEFAULT_SHORT_VIDEO_PATTERNS = [
  'https://www.youtube.com/shorts/${id}',
  'https://youtube.com/shorts/${id}',
  'https://m.youtube.com/shorts/${id}',
  'https://www.instagram.com/reel/${id}',
  'https://instagram.com/reel/${id}',
  'https://www.instagram.com/reels/${id}',
  'https://instagram.com/reels/${id}',
  'https://www.facebook.com/reel/${id}',
  'https://facebook.com/reel/${id}',
  'https://www.facebook.com/reels/${id}',
  'https://facebook.com/reels/${id}',
  'https://m.facebook.com/reel/${id}',
  'https://www.tiktok.com/*/${id}',
  'https://www.snapchat.com/spotlight/${id}',
  'https://mojapp.in/${id}',
  'https://www.mojapp.in/${id}',
  'https://myjosh.in/${id}',
  'https://share.myjosh.in/${id}',
  'https://chingari.io/${id}',
  'https://www.chingari.io/${id}',
  'https://www.roposo.com/${id}',
  'https://roposo.com/${id}',
  'https://sharechat.com/${id}',
  'https://www.sharechat.com/${id}',
  'https://likee.video/${id}',
  'https://www.likee.video/${id}',
  'https://triller.co/${id}',
  'https://www.triller.co/${id}',
  'https://kwai.com/${id}',
  'https://www.kwai.com/${id}',
  'https://lemon8-app.com/${id}',
  'https://www.lemon8-app.com/${id}'
];

export function matchUrlAgainstPattern(urlStr: string, pattern: string): { matches: boolean; id?: string } {
  try {
    const cleanPattern = pattern.trim();
    if (!cleanPattern) return { matches: false };

    // Placeholder replacement
    // Replace ${id} and ${ID} with a unique token
    let temp = cleanPattern.replace(/\$\{id\}/gi, '___ID___');
    // Replace * with a unique token
    temp = temp.replace(/\*/g, '___WILDCARD___');

    // Escape regexp characters
    let escaped = temp.replace(/[.+^${}()|[\]\\]/g, '\\$&');

    // Restore our placeholders to regexp patterns
    // ID capturing group (at least 1 char, non-slash/non-hash/non-query/non-space)
    escaped = escaped.replace(/___ID___/g, '([^/?#\\s/]+)');
    // Wildcard matching (anything)
    escaped = escaped.replace(/___WILDCARD___/g, '.*');

    // Allow optional protocol if pattern doesn't specify one
    let prefix = '';
    if (!cleanPattern.match(/^https?:\/\//i)) {
      prefix = '^(?:https?:\\/\\/)?(?:www\\.)?';
    } else {
      prefix = '^';
    }

    // Allow optional trailing slash, query string, and hash at the end
    const regexStr = prefix + escaped + '\\/?(?:\\?.*)?(?:#.*)?$';
    const regex = new RegExp(regexStr, 'i');

    const match = urlStr.match(regex);
    if (match) {
      // Find the ID. It's the first captured group.
      const id = match[1] || 'short';
      return { matches: true, id };
    }
  } catch (e) {
    console.error('Error matching pattern:', pattern, e);
  }
  return { matches: false };
}
