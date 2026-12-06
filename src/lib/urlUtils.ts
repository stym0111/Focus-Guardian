const MEANINGFUL_QUERY_PARAMS = new Set([
  'v',
  'q',
  'query',
  'search_query',
  'p',
  'id',
  'list',
  'tab',
  'page',
  'article',
  'topic',
  's',
]);

/**
 * Checks whether a URL is an eligible public web page where AI1 evaluation and
 * content script overlays are allowed to run.
 */
export function isEligibleWebUrl(urlStr?: string | null): boolean {
  if (!urlStr || typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('about:') ||
    lower.startsWith('edge://') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('view-source:') ||
    lower.startsWith('moz-extension://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:')
  ) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.pathname.includes('/_/chrome/newtab')) {
      return false;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a URL for session decision caching while stripping noisy tracking
 * parameters and retaining content-identifying query params and SPA hash routes.
 */
export function normalizeGuardianUrl(urlStr: string, fallbackDomain: string = ''): string {
  try {
    const parsed = new URL(urlStr);
    const domain = parsed.hostname.replace(/^www\./i, '').toLowerCase() || fallbackDomain.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';

    const keptParams: string[] = [];
    for (const [key, val] of parsed.searchParams.entries()) {
      if (MEANINGFUL_QUERY_PARAMS.has(key.toLowerCase()) && val) {
        keptParams.push(`${key}=${val.slice(0, 80)}`);
      }
    }
    keptParams.sort();

    let hashRoute = '';
    if (parsed.hash && (parsed.hash.startsWith('#/') || parsed.hash.startsWith('#!/'))) {
      const qIdx = parsed.hash.indexOf('?');
      if (qIdx === -1) {
        hashRoute = parsed.hash.slice(0, 100);
      } else {
        const hashPath = parsed.hash.slice(0, qIdx).slice(0, 80);
        const hashParams = new URLSearchParams(parsed.hash.slice(qIdx + 1));
        const keptHashParams: string[] = [];
        for (const [key, val] of hashParams.entries()) {
          if (MEANINGFUL_QUERY_PARAMS.has(key.toLowerCase()) && val) {
            keptHashParams.push(`${key}=${val.slice(0, 60)}`);
          }
        }
        keptHashParams.sort();
        hashRoute = keptHashParams.length > 0 ? `${hashPath}?${keptHashParams.join('&')}` : hashPath;
      }
    }

    const queryPart = keptParams.length > 0 ? `?${keptParams.join('&')}` : '';
    return `${domain}${cleanPath}${queryPart}${hashRoute}`.slice(0, 220);
  } catch {
    return (fallbackDomain || urlStr || 'unknown').toLowerCase().slice(0, 220);
  }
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
  const trimmed = input.trim();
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
  } catch {}

  return false;
}

export function getDomainFromUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    if (url.protocol === 'chrome:' || url.protocol === 'chrome-extension:' || url.protocol === 'file:') {
      return 'browser-pages';
    }

    const domain = url.hostname.replace('www.', '');

    // Handle local PDFs served via http (e.g. local dev servers)
    if (url.pathname.toLowerCase().endsWith('.pdf')) {
      return 'browser-pages';
    }

    return domain;
  } catch {
    if (urlStr.startsWith('file://')) return 'browser-pages';
    return null;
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
  'https://www.lemon8-app.com/${id}',
];

export function matchUrlAgainstPattern(urlStr: string, pattern: string): { matches: boolean; id?: string } {
  try {
    const cleanPattern = pattern.trim();
    if (!cleanPattern) return { matches: false };

    let temp = cleanPattern.replace(/\$\{id\}/gi, '___ID___');
    temp = temp.replace(/\*/g, '___WILDCARD___');

    let escaped = temp.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    escaped = escaped.replace(/___ID___/g, '([^/?#\\s/]+)');
    escaped = escaped.replace(/___WILDCARD___/g, '.*');

    let prefix = '';
    if (!cleanPattern.match(/^https?:\/\//i)) {
      prefix = '^(?:https?:\\/\\/)?(?:www\\.)?';
    } else {
      prefix = '^';
    }

    const regexStr = prefix + escaped + '\\/?(?:\\?.*)?(?:#.*)?$';
    const regex = new RegExp(regexStr, 'i');

    const match = urlStr.match(regex);
    if (match) {
      const id = match[1] || 'short';
      return { matches: true, id };
    }
  } catch (e) {
    console.error('Error matching pattern:', pattern, e);
  }
  return { matches: false };
}
