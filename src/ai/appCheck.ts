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

export async function clearCachedAppCheckToken(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      await chrome.storage.local.remove(APP_CHECK_STORAGE_KEY);
    } catch {
      // Ignore storage remove errors
    }
  }
}

async function getOptionalFirebaseIdToken(): Promise<string | null> {
  try {
    const { auth } = await import('../firebase');
    if (auth && typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    if (auth?.currentUser) {
      return await auth.currentUser.getIdToken();
    }
  } catch {
    // Firebase Auth may be unavailable in isolated test contexts; proceed without bearer token
  }
  return null;
}

async function fetchTokenFromEndpoint(endpoint: string): Promise<AppCheckToken> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const idToken = await getOptionalFirebaseIdToken();
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
  });
  if (!response.ok) {
    let errDetail = '';
    try {
      const errJson = (await response.json()) as { error?: string };
      if (errJson?.error) errDetail = `: ${errJson.error}`;
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(`App Check token endpoint returned HTTP ${response.status}${errDetail}`);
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
      : Date.now() + (typeof json.ttlMillis === 'number' ? json.ttlMillis : 300_000);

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

  const hasTokenSource = Boolean(
    customTokenFetcher || envConfig.tokenEndpoint || debugModeActive
  );
  if (!hasTokenSource) {
    if (!warnedMissingTokenSource) {
      warnedMissingTokenSource = true;
      console.info(
        '[AI:AppCheck] Skipping App Check initialization (no CustomProvider endpoint or debug token configured).'
      );
    }
    return null;
  }

  // Clear any legacy cached session token so limited-use App Check tokens are always fetched fresh
  void clearCachedAppCheckToken();

  const provider = new CustomProvider({
    getToken: async (): Promise<AppCheckToken> => {
      if (customTokenFetcher) {
        return customTokenFetcher();
      }

      if (envConfig.tokenEndpoint) {
        try {
          const minted = await fetchTokenFromEndpoint(envConfig.tokenEndpoint);
          console.info('[AI:AppCheck] Fetched fresh App Check token from endpoint.');
          return minted;
        } catch (err: any) {
          console.error('[AI:AppCheck] Failed to fetch App Check token:', err?.message || err);
          throw err;
        }
      }

      throw new Error('App Check token provider is not configured for this extension build.');
    },
  });

  try {
    // Disable background Refresher when using 5-minute limited-use tokens: Firebase's
    // Refresher schedules `expireTime - 5m`, which evaluates to 0ms for 5m tokens and
    // triggers an infinite refresh loop. `getLimitedUseToken()` fetches on demand instead.
    cachedAppCheck = initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: false,
    });
    lastInitError = undefined;
    console.info(
      `[AI:AppCheck] Initialized CustomProvider (debugMode=${debugModeActive}, endpointConfigured=${Boolean(
        envConfig.tokenEndpoint
      )}).`
    );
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
