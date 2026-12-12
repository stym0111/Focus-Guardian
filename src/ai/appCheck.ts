import type { FirebaseApp } from 'firebase/app';
import {
  initializeAppCheck,
  CustomProvider,
  getLimitedUseToken,
  getToken,
  type AppCheck,
  type AppCheckToken,
} from 'firebase/app-check';
import { getAppCheckEnvConfig, isExtensionDevBuild } from './config';

export type AppCheckTokenFetcher = (isLimitedUse?: boolean) => Promise<AppCheckToken>;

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

async function getFirebaseIdTokenIfSignedIn(): Promise<string | null> {
  try {
    const { auth } = await import('../firebase');
    if (auth && typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    if (auth?.currentUser) {
      return await auth.currentUser.getIdToken();
    }
  } catch {
    // Firebase Auth may be unavailable in isolated test contexts
  }
  return null;
}

async function fetchTokenFromEndpoint(
  endpoint: string,
  limitedUse: boolean,
  idToken: string
): Promise<AppCheckToken> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ limitedUse }),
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

  // Track whether the caller is getLimitedUseToken() (AI Logic) vs getToken() (Firestore/Auth)
  // so single-use tokens are not cached into IndexedDB as reusable standard tokens.
  let pendingLimitedUseHint = false;
  const provider = new CustomProvider({
    getToken: async (): Promise<AppCheckToken> => {
      const isLimitedUse = pendingLimitedUseHint;
      pendingLimitedUseHint = false;

      if (customTokenFetcher) {
        return customTokenFetcher(isLimitedUse);
      }

      if (envConfig.tokenEndpoint) {
        const idToken = await getFirebaseIdTokenIfSignedIn();
        if (!idToken) {
          throw new Error('Sign in with Google before requesting an App Check token.');
        }
        try {
          const minted = await fetchTokenFromEndpoint(
            envConfig.tokenEndpoint,
            isLimitedUse,
            idToken
          );
          console.info(
            `[AI:AppCheck] Fetched fresh App Check token from endpoint (limitedUse=${isLimitedUse}).`
          );
          return minted;
        } catch (err: any) {
          console.error('[AI:AppCheck] Failed to fetch App Check token:', err?.message || err);
          throw err;
        }
      }

      throw new Error('App Check token provider is not configured for this extension build.');
    },
  });

  const baseGetToken = (provider as any).getToken.bind(provider) as (
    isLimitedUse?: boolean
  ) => Promise<any>;
  (provider as any).getToken = (isLimitedUse?: boolean) => {
    pendingLimitedUseHint = Boolean(isLimitedUse);
    return baseGetToken();
  };

  try {
    // Keep auto-refresh disabled so idle extension contexts never trigger unauthenticated
    // background network calls; getToken() refreshes on demand and caches 1h standard tokens,
    // while getLimitedUseToken() fetches fresh single-use tokens for AI Logic.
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
    const res = forceRefresh
      ? await getLimitedUseToken(cachedAppCheck)
      : await getToken(cachedAppCheck, false);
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
