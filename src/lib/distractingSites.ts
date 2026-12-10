import {
  DEFAULT_SHORT_VIDEO_PATTERNS,
  isDomainMatch,
  matchUrlAgainstPattern,
  normalizeDomain,
} from './urlUtils';

// Categories in website-categories.json:
// 0 Social, 1 Video, 2 Short Video, 3 Gaming, 6 Entertainment, 10 Adult, 11 Gambling, 12 Dating
const DISTRACTING_CATEGORY_INDICES = new Set([0, 1, 2, 3, 6, 10, 11, 12]);

const NON_DISTRACTING_EXCEPTIONS = new Set([
  'linkedin.com',
  'apple.com',
]);

const PRODUCTIVE_SUBDOMAIN_PREFIXES = [
  'developer.',
  'developers.',
  'docs.',
  'api.',
  'studio.',
  'support.',
];

const EXTRA_DISTRACTING_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'threads.net',
  'snapchat.com',
  'pinterest.com',
  'reddit.com',
  'quora.com',
  '4chan.org',
  '8kun.top',
  'netflix.com',
  'twitch.tv',
  'kick.com',
  'hulu.com',
  'disneyplus.com',
  'primevideo.com',
  'max.com',
  'crunchyroll.com',
  '9gag.com',
  'imgur.com',
  'buzzfeed.com',
  'ifunny.co',
  'tv.apple.com',
];

/**
 * Determines whether a site is commonly distracting or non-productive,
 * combining IndexedDB website-categories classification with curated defaults.
 */
export function isCommonlyDistractingSite(
  domain: string,
  categoryIndex?: number,
  url?: string
): boolean {
  const cleanDomain = normalizeDomain(domain);
  if (!cleanDomain || cleanDomain === 'browser-pages') return false;

  if (PRODUCTIVE_SUBDOMAIN_PREFIXES.some((prefix) => cleanDomain.startsWith(prefix))) {
    return false;
  }

  if (NON_DISTRACTING_EXCEPTIONS.has(cleanDomain)) {
    return false;
  }

  if (
    url &&
    DEFAULT_SHORT_VIDEO_PATTERNS.some((pattern) => matchUrlAgainstPattern(url, pattern).matches)
  ) {
    return true;
  }

  if (EXTRA_DISTRACTING_DOMAINS.some((d) => isDomainMatch(d, cleanDomain))) {
    return true;
  }

  if (categoryIndex !== undefined && DISTRACTING_CATEGORY_INDICES.has(categoryIndex)) {
    return true;
  }

  return false;
}

/**
 * Parses flexible duration strings such as "5", "2m", "10 min", "15 minutes",
 * "1h", "1.5 hours", "1h 30m", or "90s" into total seconds.
 * Returns null if the input cannot be parsed into a positive duration.
 */
export function parseDurationToSeconds(raw: string): number | null {
  const text = (raw || '').trim().toLowerCase();
  if (!text) return null;

  // Bare number -> minutes
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const mins = parseFloat(text);
    if (!Number.isFinite(mins) || mins <= 0) return null;
    return Math.max(10, Math.min(8 * 3600, Math.round(mins * 60)));
  }

  // Compound or unit-suffixed durations: e.g. "1h 30m", "15 minutes", "2m", "90s"
  const tokenRe = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g;
  let totalSeconds = 0;
  let matchedChars = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    const value = parseFloat(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value) || value < 0) return null;
    if (unit.startsWith('h')) {
      totalSeconds += value * 3600;
    } else if (unit.startsWith('m')) {
      totalSeconds += value * 60;
    } else if (unit.startsWith('s')) {
      totalSeconds += value;
    }
    matchedChars += match[0].length;
  }

  // Reject inputs that contain extra unrecognized text (ignoring spaces/commas)
  const strippedRemainder = text.replace(tokenRe, '').replace(/[\s,]+/g, '');
  if (matchedChars === 0 || strippedRemainder.length > 0 || totalSeconds <= 0) {
    return null;
  }

  return Math.max(10, Math.min(8 * 3600, Math.round(totalSeconds)));
}

/**
 * Formats seconds into a clean human-readable duration label.
 */
export function formatDurationSeconds(seconds: number): string {
  const clamped = Math.max(1, Math.round(seconds));
  if (clamped < 60) {
    return `${clamped}s`;
  }
  const totalMins = Math.round(clamped / 60);
  if (totalMins < 60) {
    return `${totalMins} min`;
  }
  const hrs = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (remMins === 0) {
    return hrs === 1 ? '1 hour' : `${hrs} hours`;
  }
  return `${hrs}h ${remMins}m`;
}
