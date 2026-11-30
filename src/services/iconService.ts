import { TrackedSite } from '../types';
import { dbService } from './db';

// In-memory synchronous cache map for fast instant lookups across components
const faviconSyncCache: Record<string, string> = {};

// Track pending fetch promises to avoid duplicate simultaneous requests for the same domain
const pendingFetches = new Map<string, Promise<string | null>>();

/**
 * Normalizes domain for favicon lookup
 */
export function normalizeDomainForFavicon(domain: string): string {
  if (!domain) return '';
  return domain.toLowerCase().trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

/**
 * Get cached favicon synchronously from in-memory cache if available.
 */
export function getFaviconSync(domain: string): string | null {
  const norm = normalizeDomainForFavicon(domain);
  return faviconSyncCache[norm] || null;
}

/**
 * Fetches an icon from a URL (or Google Favicon API) and converts it to a Base64 data URL.
 */
export async function fetchAndConvertToBase64(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (blob.size === 0) throw new Error('Empty icon blob');

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:image')) {
          resolve(reader.result);
        } else {
          resolve(null);
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    return null;
  }
}

/**
 * Primary method: Returns cached base64 favicon from in-memory cache or IndexedDB.
 * If missing, fetches from Google Favicon API (or preferredUrl), converts to Base64, caches in IndexedDB, and returns it.
 */
export async function getOrFetchFavicon(domain: string, preferredUrl?: string): Promise<string | null> {
  const norm = normalizeDomainForFavicon(domain);
  if (
    !norm ||
    norm.startsWith('__') ||
    norm === 'browser-pages' ||
    norm === 'media playing' ||
    norm === 'idle time' ||
    norm === 'short videos' ||
    (!norm.includes('.') && !norm.includes('localhost'))
  ) {
    return null;
  }

  // 1. Check in-memory sync cache
  if (faviconSyncCache[norm]) {
    return faviconSyncCache[norm];
  }

  // 2. Avoid duplicate concurrent fetches for the same domain
  if (pendingFetches.has(norm)) {
    return pendingFetches.get(norm)!;
  }

  const fetchPromise = (async () => {
    try {
      // 3. Check IndexedDB
      const cached = await dbService.getFavicon(norm);
      if (cached) {
        faviconSyncCache[norm] = cached;
        return cached;
      }

      // 4. If offline, cannot fetch remote
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return null;
      }

      // 5. Fetch from remote (Try Google Favicon API first, or preferredUrl, then fallback to icon.horse)
      const primaryUrl = preferredUrl || `https://www.google.com/s2/favicons?domain=${norm}&sz=64`;
      let base64 = await fetchAndConvertToBase64(primaryUrl);

      if (!base64 && primaryUrl !== `https://icon.horse/icon/${norm}`) {
        base64 = await fetchAndConvertToBase64(`https://icon.horse/icon/${norm}`);
      }

      if (base64) {
        faviconSyncCache[norm] = base64;
        await dbService.saveFavicon(norm, base64);
        return base64;
      }

      return null;
    } finally {
      pendingFetches.delete(norm);
    }
  })();

  pendingFetches.set(norm, fetchPromise);
  return fetchPromise;
}

/**
 * Backward-compatible helper: Fetches icon as base64 for a given domain
 */
export async function getIconAsBase64(domain: string): Promise<string | null> {
  return getOrFetchFavicon(domain);
}

/**
 * Batch caches icons for a list of domains or tracked sites in the background.
 */
export async function cacheMissingIcons(sites: TrackedSite[]): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const updates: { id: string; patches: Partial<TrackedSite> }[] = [];

  for (const site of sites) {
    if (!site.domain) continue;
    const norm = normalizeDomainForFavicon(site.domain);

    if (site.cachedIcon) {
      faviconSyncCache[norm] = site.cachedIcon;
      dbService.saveFavicon(norm, site.cachedIcon).catch(() => {});
      continue;
    }

    const base64 = await getOrFetchFavicon(norm, site.icon);
    if (base64) {
      updates.push({
        id: site.id,
        patches: { cachedIcon: base64 }
      });
    }
  }

  if (updates.length > 0) {
    await dbService.patchSites(updates);
  }
}

/**
 * Pre-warms the in-memory cache with all favicons stored in IndexedDB.
 */
export async function preloadFaviconCache(): Promise<void> {
  try {
    const map = await dbService.getFaviconsMap();
    Object.assign(faviconSyncCache, map);
  } catch (err) {
    console.warn("Failed to preload favicon cache:", err);
  }
}

// Auto-run preload on module import
if (typeof window !== 'undefined') {
  preloadFaviconCache().catch(() => {});
}

