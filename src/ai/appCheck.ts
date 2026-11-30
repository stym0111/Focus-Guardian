import type { FirebaseApp } from 'firebase/app';
import {
  initializeAppCheck,
  CustomProvider,
  getToken,
  type AppCheck,
  type AppCheckToken,
} from 'firebase/app-check';
import { getAppCheckEnvConfig, isExtensionDevBuild } from './config';

export const APP_CHECK_STORAGE_KEY = 'guardianAppCheckToken';

export type AppCheckTokenFetcher = () => Promise<AppCheckToken>;

export interface AppCheckStatus {
  initialized: boolean;
  providerKind: 'custom_provider' | 'none';
  debugModeActive: boolean;
  hasTokenSource: boolean;
  lastError?: string;
}

let cachedAppCheck: AppCheck | null = null;
let customTokenFetcher: AppCheckTokenFetcher | null = null;
let lastInitError: string | undefined;
let debugModeActive = false;
let warnedMissingTokenSource = false;

/**
 * Allows future backend/worker auth layers to supply an App Check token fetcher
 * (for example exchanging an authenticated session for an Admin-signed App Check token).
 */
export function setAppCheckTokenFetcher(fetcher: AppCheckTokenFetcher | null): void {
  customTokenFetcher = fetcher;
}

async function readStoredAppCheckToken(): Promise<AppCheckToken | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const res = await chrome.storage.local.get(APP_CHECK_STORAGE_KEY);
      const entry = res?.[APP_CHECK_STORAGE_KEY] as
        | { token?: string; expireTimeMillis?: number }
        | undefined;
      if (
        entry?.token &&
        typeof entry.expireTimeMillis === 'number' &&
        entry.expireTimeMillis > Date.now() + 30_000
      ) {
        return {
          token: entry.token,
          expireTimeMillis: entry.expireTimeMillis,
        };
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return null;
}

async function fetchTokenFromEndpoint(endpoint: string): Promise<AppCheckToken> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`App Check token endpoint returned HTTP ${response.status}`);
  }
  const json = (await response.json()) as {
    token?: string;
    expireTimeMillis?: number;
    ttlMillis?: number;
  };
  if (!json?.token) {
    throw new Error('App Check token endpoint response missing token');
  }
  const expireTimeMillis =
    typeof json.expireTimeMillis === 'number'
      ? json.expireTimeMillis
      : Date.now() + (typeof json.ttlMillis === 'number' ? json.ttlMillis : 3_600_000);

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local
      .set({
        [APP_CHECK_STORAGE_KEY]: { token: json.token, expireTimeMillis },
      })
      .catch(() => {});
  }

  return { token: json.token, expireTimeMillis };
}

/**
 * Initializes Firebase App Check in a Manifest V3-safe way.
 *
 * - Never injects remote reCAPTCHA scripts (which violate MV3 CSP and fail in service workers).
 * - Uses `CustomProvider` in all extension contexts (service worker & side panel).
 * - Enables App Check debug tokens strictly in development builds (`!PROD`), never in production.
 * - Fails gracefully if no backend CustomProvider token source is configured yet so on-device
 *   Gemini Nano and non-enforced Firebase features continue operating normally.
 */
export function ensureAppCheckInitialized(app: FirebaseApp): AppCheck | null {
  if (cachedAppCheck) {
    return cachedAppCheck;
  }

  const envConfig = getAppCheckEnvConfig();
  const isDev = isExtensionDevBuild();

  // Strictly gate debug token global to non-production builds
  if (isDev && envConfig.enableDebugInDev) {
    const g = globalThis as Record<string, unknown>;
    g.FIREBASE_APPCHECK_DEBUG_TOKEN = envConfig.debugToken || true;
    debugModeActive = true;
  } else {
    debugModeActive = false;
  }

  const provider = new CustomProvider({
    getToken: async (): Promise<AppCheckToken> => {
      if (customTokenFetcher) {
        return customTokenFetcher();
      }

      const stored = await readStoredAppCheckToken();
      if (stored) {
        return stored;
      }

      if (envConfig.tokenEndpoint) {
        return fetchTokenFromEndpoint(envConfig.tokenEndpoint);
      }

      if (!warnedMissingTokenSource) {
        warnedMissingTokenSource = true;
        console.warn(
          '[AI:AppCheck] No App Check CustomProvider token source configured yet. ' +
            'Cloud calls work while App Check enforcement is off, or configure a dev debug token / production CustomProvider.'
        );
      }
      throw new Error('App Check token provider is not configured for this extension build.');
    },
  });

  try {
    cachedAppCheck = initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: Boolean(
        customTokenFetcher || envConfig.tokenEndpoint || debugModeActive
      ),
    });
    lastInitError = undefined;
    return cachedAppCheck;
  } catch (err: any) {
    // Handle re-initialization gracefully in HMR/multi-bundle scenarios
    lastInitError = err?.message || String(err);
    console.warn('[AI:AppCheck] Initialization warning:', lastInitError);
    return null;
  }
}

export async function probeAppCheckToken(forceRefresh = false): Promise<string | null> {
  if (!cachedAppCheck) return null;
  try {
    const res = await getToken(cachedAppCheck, forceRefresh);
    return res?.token || null;
  } catch {
    return null;
  }
}

export function getAppCheckStatus(): AppCheckStatus {
  const envConfig = getAppCheckEnvConfig();
  return {
    initialized: Boolean(cachedAppCheck),
    providerKind: cachedAppCheck ? 'custom_provider' : 'none',
    debugModeActive,
    hasTokenSource: Boolean(
      customTokenFetcher || envConfig.tokenEndpoint || debugModeActive
    ),
    lastError: lastInitError,
  };
}
