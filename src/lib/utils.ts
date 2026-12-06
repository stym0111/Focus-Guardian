import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
export {
  normalizeDomain,
  normalizeRedirectUrl,
  isDomainMatch,
  getDomainFromUrl,
  DEFAULT_SHORT_VIDEO_PATTERNS,
  matchUrlAgainstPattern,
} from './urlUtils';

/**
 * Utility for joining tailwind classes in a clean way, handling conflicts
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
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
