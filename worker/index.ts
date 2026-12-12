export interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_APP_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
  ALLOWED_EXTENSION_IDS?: string;
  ALLOW_LOCALHOST?: string;
  REQUIRE_FIREBASE_AUTH?: string;
  APPCHECK_TTL_SECONDS?: string;
  APPCHECK_LIMITED_USE?: string;
}

interface JwkWithKid extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

const APPCHECK_CUSTOM_TOKEN_AUDIENCE =
  'https://firebaseappcheck.googleapis.com/google.firebase.appcheck.v1.TokenExchangeService';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const FIREBASE_AUTH_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let cachedSigningKey: { pemHash: string; key: CryptoKey } | null = null;
let cachedOAuthToken: { clientEmail: string; accessToken: string; expiresAtMs: number } | null = null;
let cachedAuthJwks: { keys: JwkWithKid[]; expiresAtMs: number } | null = null;

const rateLimitBuckets = new Map<string, { count: number; resetAtMs: number }>();
const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const AUTH_RATE_LIMIT_MAX = 120;
const GUEST_RATE_LIMIT_MAX = 60;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(value: unknown): string {
  return base64UrlEncodeBytes(textEncoder.encode(JSON.stringify(value)));
}

function base64UrlDecodeToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizePem(rawPem: string): string {
  return rawPem
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\n/g, '\n');
}

function pemToDerBytes(rawPem: string): Uint8Array {
  const normalized = normalizePem(rawPem);
  const base64Body = normalized
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');

  if (!base64Body) {
    throw new Error('FIREBASE_PRIVATE_KEY is empty or invalid PEM.');
  }

  const binary = atob(base64Body);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    der[i] = binary.charCodeAt(i);
  }
  return der;
}

async function hashShort(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return base64UrlEncodeBytes(new Uint8Array(digest).subarray(0, 12));
}

async function getServiceAccountSigningKey(rawPem: string): Promise<CryptoKey> {
  const pemHash = await hashShort(rawPem);
  if (cachedSigningKey && cachedSigningKey.pemHash === pemHash) {
    return cachedSigningKey.key;
  }

  const der = pemToDerBytes(rawPem);
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  cachedSigningKey = { pemHash, key };
  return key;
}

async function signRs256Jwt(
  payload: Record<string, unknown>,
  signingKey: CryptoKey
): Promise<string> {
  const headerSegment = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const payloadSegment = base64UrlEncodeJson(payload);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    signingKey,
    textEncoder.encode(signingInput)
  );
  const signatureSegment = base64UrlEncodeBytes(new Uint8Array(signature));
  return `${signingInput}.${signatureSegment}`;
}

async function getGoogleAccessToken(
  clientEmail: string,
  signingKey: CryptoKey
): Promise<string> {
  const nowMs = Date.now();
  if (
    cachedOAuthToken &&
    cachedOAuthToken.clientEmail === clientEmail &&
    cachedOAuthToken.expiresAtMs > nowMs + 60_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const assertion = await signRs256Jwt(
    {
      iss: clientEmail,
      sub: clientEmail,
      scope: GOOGLE_CLOUD_PLATFORM_SCOPE,
      aud: GOOGLE_OAUTH_TOKEN_URL,
      iat,
      exp: iat + 3600,
    },
    signingKey
  );

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const resp = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Google OAuth2 token request failed (${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth2 response did not include access_token.');
  }

  const ttlMs = (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
  cachedOAuthToken = {
    clientEmail,
    accessToken: data.access_token,
    expiresAtMs: nowMs + ttlMs,
  };
  return data.access_token;
}

function parseTtlSeconds(raw?: string): number {
  const parsed = Number(raw || '3600');
  if (!Number.isFinite(parsed)) return 3600;
  // Firebase App Check accepts custom token TTLs from 30 minutes (1800s) to 7 days (604800s)
  return Math.max(1800, Math.min(604800, Math.floor(parsed)));
}

function parseDurationMillis(ttlString?: string, fallbackSeconds = 3600): number {
  if (ttlString && ttlString.endsWith('s')) {
    const seconds = Number(ttlString.slice(0, -1));
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.floor(seconds * 1000);
    }
  }
  return fallbackSeconds * 1000;
}

async function mintFirebaseAppCheckToken(
  env: Env,
  requestedLimitedUse?: boolean
): Promise<{
  token: string;
  expireTimeMillis: number;
  ttlMillis: number;
}> {
  const projectId = (env.FIREBASE_PROJECT_ID || '').trim();
  const appId = (env.FIREBASE_APP_ID || '').trim();
  const clientEmail = (env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = env.FIREBASE_PRIVATE_KEY || '';

  if (!projectId || !appId || !clientEmail || !privateKey) {
    throw new Error(
      'Worker is missing required Firebase configuration (FIREBASE_PROJECT_ID, FIREBASE_APP_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY).'
    );
  }

  const signingKey = await getServiceAccountSigningKey(privateKey);
  const accessToken = await getGoogleAccessToken(clientEmail, signingKey);

  const limitedUse =
    typeof requestedLimitedUse === 'boolean'
      ? requestedLimitedUse
      : env.APPCHECK_LIMITED_USE !== 'false';
  const ttlSeconds = parseTtlSeconds(env.APPCHECK_TTL_SECONDS);
  const iat = Math.floor(Date.now() / 1000);
  const customToken = await signRs256Jwt(
    {
      iss: clientEmail,
      sub: clientEmail,
      app_id: appId,
      aud: APPCHECK_CUSTOM_TOKEN_AUDIENCE,
      iat,
      exp: iat + 300,
      ...(limitedUse ? {} : { ttl: `${ttlSeconds}s` }),
    },
    signingKey
  );

  const exchangeUrl = `https://firebaseappcheck.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/apps/${encodeURIComponent(appId)}:exchangeCustomToken`;

  const exchangeResp = await fetch(exchangeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      customToken,
      ...(limitedUse ? { limitedUse: true } : {}),
    }),
  });

  if (!exchangeResp.ok) {
    const errText = await exchangeResp.text().catch(() => '');
    throw new Error(`Firebase App Check exchangeCustomToken failed (${exchangeResp.status}): ${errText}`);
  }

  const exchangeData = (await exchangeResp.json()) as { token?: string; ttl?: string };
  if (!exchangeData.token) {
    throw new Error('Firebase App Check response missing token.');
  }

  const ttlMillis = parseDurationMillis(exchangeData.ttl, limitedUse ? 300 : ttlSeconds);
  return {
    token: exchangeData.token,
    expireTimeMillis: Date.now() + ttlMillis,
    ttlMillis,
  };
}

async function getFirebaseAuthJwks(): Promise<JwkWithKid[]> {
  const nowMs = Date.now();
  if (cachedAuthJwks && cachedAuthJwks.expiresAtMs > nowMs) {
    return cachedAuthJwks.keys;
  }

  const resp = await fetch(FIREBASE_AUTH_JWKS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase Auth JWKS (${resp.status})`);
  }

  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const json = (await resp.json()) as { keys?: JwkWithKid[] };
  const keys = Array.isArray(json.keys) ? json.keys : [];

  cachedAuthJwks = {
    keys,
    expiresAtMs: nowMs + Math.max(60, maxAgeSec) * 1000,
  };
  return keys;
}

async function verifyFirebaseIdToken(
  idToken: string,
  projectId: string
): Promise<{ uid: string }> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = JSON.parse(textDecoder.decode(base64UrlDecodeToBytes(headerSeg))) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(textDecoder.decode(base64UrlDecodeToBytes(payloadSeg))) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid Firebase ID token algorithm or missing kid.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Firebase ID token missing valid sub.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Firebase ID token is expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued in the future.');
  }

  const keys = await getFirebaseAuthJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw new Error('Firebase ID token signing key not found.');
  }

  const publicKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    base64UrlDecodeToBytes(sigSeg),
    textEncoder.encode(`${headerSeg}.${payloadSeg}`)
  );

  if (!verified) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  return { uid: payload.sub };
}

function getAllowedOrigins(env: Env): Set<string> {
  const allowed = new Set<string>();
  const rawIds = env.ALLOWED_EXTENSION_IDS || 'ghgchnonkmhcpadhogbbbomeegialbgp';
  for (const part of rawIds.split(',')) {
    const id = part.trim();
    if (id) {
      allowed.add(`chrome-extension://${id}`);
    }
  }
  if (env.ALLOW_LOCALHOST === 'true') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }
  return allowed;
}

function buildCorsHeaders(origin: string | null, allowedOrigins: Set<string>): Record<string, string> {
  const allowOrigin =
    origin && allowedOrigins.has(origin) ? origin : Array.from(allowedOrigins)[0] || '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function checkRateLimit(bucketKey: string, maxRequests: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  // Keep in-isolate memory bounded under high traffic
  if (rateLimitBuckets.size > 5000) {
    for (const [key, entry] of rateLimitBuckets.entries()) {
      if (entry.resetAtMs <= now) {
        rateLimitBuckets.delete(key);
      }
    }
  }

  const existing = rateLimitBuckets.get(bucketKey);
  if (!existing || existing.resetAtMs <= now) {
    rateLimitBuckets.set(bucketKey, { count: 1, resetAtMs: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowedOrigins = getAllowedOrigins(env);
    const corsHeaders = buildCorsHeaders(origin, allowedOrigins);

    if (request.method === 'OPTIONS') {
      if (origin && !allowedOrigins.has(origin)) {
        return new Response(null, { status: 403, headers: corsHeaders });
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      const configured = Boolean(
        env.FIREBASE_PROJECT_ID &&
          env.FIREBASE_APP_ID &&
          env.FIREBASE_CLIENT_EMAIL &&
          env.FIREBASE_PRIVATE_KEY
      );
      return jsonResponse(
        {
          ok: true,
          service: 'focus-guardian-appcheck',
          configured,
          requireFirebaseAuth: env.REQUIRE_FIREBASE_AUTH === 'true',
          allowedOriginsCount: allowedOrigins.size,
        },
        200,
        corsHeaders
      );
    }

    if (request.method === 'POST' && url.pathname === '/appcheck-token') {
      // 1. Verify Origin matches our pinned Chrome Extension ID (or localhost if enabled)
      if (!origin || !allowedOrigins.has(origin)) {
        console.warn('[appcheck-worker] 403 Forbidden origin:', origin || '(missing)');
        return jsonResponse(
          { error: 'Forbidden: request origin is not an authorized Focus Guardian extension.' },
          403,
          corsHeaders
        );
      }

      // 2. Verify Firebase Auth ID token if provided or required
      const authHeader = request.headers.get('Authorization') || '';
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      const requireAuth = env.REQUIRE_FIREBASE_AUTH === 'true';

      let verifiedUid: string | null = null;
      if (bearerMatch?.[1]) {
        try {
          const authResult = await verifyFirebaseIdToken(
            bearerMatch[1].trim(),
            (env.FIREBASE_PROJECT_ID || '').trim()
          );
          verifiedUid = authResult.uid;
        } catch (err: any) {
          console.warn('[appcheck-worker] 401 Invalid Firebase ID token:', err?.message || err);
          return jsonResponse(
            { error: `Unauthorized: ${err?.message || 'Invalid Firebase ID token'}` },
            401,
            corsHeaders
          );
        }
      } else if (requireAuth) {
        console.warn('[appcheck-worker] 401 Missing Firebase ID token (REQUIRE_FIREBASE_AUTH=true)');
        return jsonResponse(
          { error: 'Unauthorized: sign in with Google before requesting an App Check token.' },
          401,
          corsHeaders
        );
      }

      // 3. Apply per-user (or per-IP for guest mode) rate limiting
      const clientIp =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'unknown';

      const rateResult = verifiedUid
        ? checkRateLimit(`uid:${verifiedUid}`, AUTH_RATE_LIMIT_MAX)
        : checkRateLimit(`ip:${clientIp}`, GUEST_RATE_LIMIT_MAX);

      if (!rateResult.allowed) {
        console.warn('[appcheck-worker] 429 Rate limit exceeded:', verifiedUid ? 'uid' : 'ip');
        return jsonResponse(
          { error: 'Rate limit exceeded for App Check token requests.' },
          429,
          { ...corsHeaders, 'Retry-After': String(rateResult.retryAfterSec) }
        );
      }

      // 4. Parse optional { limitedUse } flag (true for AI Logic replay protection, false for reusable 1h tokens)
      let requestedLimitedUse: boolean | undefined;
      try {
        const rawBody = await request.text();
        if (rawBody.trim()) {
          const parsedBody = JSON.parse(rawBody) as { limitedUse?: unknown };
          if (typeof parsedBody?.limitedUse === 'boolean') {
            requestedLimitedUse = parsedBody.limitedUse;
          }
        }
      } catch {
        // Ignore empty or non-JSON request body; fall back to env.APPCHECK_LIMITED_USE
      }

      // 5. Mint and return a Firebase App Check token via exchangeCustomToken
      try {
        const minted = await mintFirebaseAppCheckToken(env, requestedLimitedUse);
        console.log(
          `[appcheck-worker] 200 Minted App Check token (authVerified=${Boolean(
            verifiedUid
          )}, ttlMillis=${minted.ttlMillis})`
        );
        return jsonResponse(
          {
            token: minted.token,
            expireTimeMillis: minted.expireTimeMillis,
            ttlMillis: minted.ttlMillis,
            authVerified: Boolean(verifiedUid),
          },
          200,
          corsHeaders
        );
      } catch (err: any) {
        console.error('[appcheck-worker] 502 Token minting error:', err?.message || err);
        return jsonResponse(
          { error: 'Failed to mint Firebase App Check token.' },
          502,
          corsHeaders
        );
      }
    }

    return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
  },
};
