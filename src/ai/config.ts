import type {
  AIBackendKind,
  AICloudModel,
  AIExecutionContext,
  AIInferencePreference,
  AIRoleConfig,
  AIRoleName,
  OnDeviceOutputLanguage,
} from './types';

export const DEFAULT_INFERENCE_MODE: AIInferencePreference = 'prefer_on_device';
export const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-3.5-flash-lite';
export const DEFAULT_VERTEX_LOCATION = 'us-central1';

// Public Cloudflare Worker URL for App Check CustomProvider (contains NO secrets).
// After deploying `worker/`, paste your `https://focus-guardian-appcheck.<your-subdomain>.workers.dev/appcheck-token`
// URL here (or set `VITE_APPCHECK_TOKEN_ENDPOINT` in `.env` to override locally).
export const DEFAULT_APPCHECK_TOKEN_ENDPOINT = 'https://focus-guardian-appcheck.satyam-73210.workers.dev/appcheck-token';

export function normalizeCloudModel(raw?: string | null): AICloudModel {
  switch (raw) {
    case 'gemini-3.5-flash-lite':
    case 'gemini-2.5-flash-lite':
      return 'gemini-3.5-flash-lite';
    case 'gemini-3.8-flash':
    case 'gemini-2.5-flash':
      return 'gemini-3.8-flash';
    case 'gemini-4-hydrogen':
      return 'gemini-4-hydrogen';
    default:
      return DEFAULT_CLOUD_MODEL;
  }
}

export const SUPPORTED_ON_DEVICE_OUTPUT_LANGUAGES: readonly OnDeviceOutputLanguage[] = [
  'de',
  'en',
  'es',
  'fr',
  'ja',
];
export const DEFAULT_ON_DEVICE_OUTPUT_LANGUAGE: OnDeviceOutputLanguage = 'en';

export function resolveOnDeviceOutputLanguage(
  requested?: string | null
): OnDeviceOutputLanguage {
  if (typeof requested === 'string') {
    const normalized = requested.trim().toLowerCase().split(/[-_]/)[0];
    if (
      (SUPPORTED_ON_DEVICE_OUTPUT_LANGUAGES as readonly string[]).includes(
        normalized
      )
    ) {
      return normalized as OnDeviceOutputLanguage;
    }
  }
  return DEFAULT_ON_DEVICE_OUTPUT_LANGUAGE;
}

function readEnvVar(key: string): string | undefined {
  try {
    const metaEnv = (typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined) || {};
    if (typeof metaEnv[key] === 'string' && metaEnv[key].length > 0) {
      return metaEnv[key];
    }
  } catch {
    // Ignore import.meta access errors
  }
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
      const val = process.env[key];
      if (val && val.length > 0) return val;
    }
  } catch {
    // Ignore process access errors
  }
  return undefined;
}

/**
 * Strictly returns true ONLY in development builds.
 * In Vite production builds (`vite build --mode production`) and esbuild prod bundles,
 * this always evaluates to `false` so dev-only features (like App Check debug tokens)
 * cannot leak into production.
 */
export function isExtensionDevBuild(): boolean {
  try {
    // Vite (`vite.config.ts`) and esbuild (`build-content.js`) statically replace
    // `process.env.EXTENSION_DEV` with a boolean literal at bundle time, whereas
    // `typeof process` is `"undefined"` in browser/Service Worker bundles.
    const raw: unknown = process.env.EXTENSION_DEV;
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore when process is undefined outside Vite/esbuild (e.g., raw browser context)
  }
  try {
    const metaEnv = (typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined) || {};
    if (metaEnv.PROD === true) {
      return false;
    }
    if (metaEnv.DEV === true) {
      return true;
    }
  } catch {
    // Ignore
  }
  return false;
}

export function getConfiguredBackend(): AIBackendKind {
  const raw = readEnvVar('VITE_FIREBASE_AI_BACKEND');
  return raw === 'vertex_ai' ? 'vertex_ai' : 'google_ai';
}

export function getConfiguredVertexLocation(): string {
  return readEnvVar('VITE_FIREBASE_VERTEX_LOCATION') || DEFAULT_VERTEX_LOCATION;
}

export function getAppCheckEnvConfig(): {
  enableDebugInDev: boolean;
  debugToken?: string;
  tokenEndpoint?: string;
} {
  const configuredEndpoint =
    readEnvVar('VITE_APPCHECK_TOKEN_ENDPOINT') || DEFAULT_APPCHECK_TOKEN_ENDPOINT || undefined;
  const isDev = isExtensionDevBuild();
  if (!isDev) {
    return {
      enableDebugInDev: false,
      tokenEndpoint: configuredEndpoint,
    };
  }

  const debugFlag = readEnvVar('VITE_FIREBASE_ENABLE_APPCHECK_DEBUG') === 'true';
  const debugToken = readEnvVar('VITE_FIREBASE_APPCHECK_DEBUG_TOKEN');

  return {
    enableDebugInDev: debugFlag || Boolean(debugToken),
    debugToken,
    tokenEndpoint: configuredEndpoint,
  };
}

export function detectExecutionContext(): AIExecutionContext {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (window.location?.pathname?.includes('offscreen.html')) {
      return 'offscreen';
    }
    return 'window';
  }
  if (typeof self !== 'undefined' && typeof (self as any).ServiceWorkerGlobalScope !== 'undefined') {
    return 'service_worker';
  }
  if (typeof chrome !== 'undefined' && typeof window === 'undefined') {
    return 'service_worker';
  }
  return 'unknown';
}

const roleRegistry = new Map<AIRoleName, AIRoleConfig>([
  [
    'focus-decision',
    {
      role: 'focus-decision',
      defaultInferenceMode: DEFAULT_INFERENCE_MODE,
      defaultCloudModel: 'gemini-3.5-flash-lite',
      defaultGenerationConfig: {
        maxOutputTokens: 32,
      },
      defaultTimeoutMs: 8_000,
      defaultOnDeviceTimeoutMs: 3_200,
      onDeviceTemperature: 0.1,
      onDeviceTopK: 3,
    },
  ],
  [
    'goal-validation',
    {
      role: 'goal-validation',
      defaultInferenceMode: DEFAULT_INFERENCE_MODE,
      defaultCloudModel: 'gemini-3.5-flash-lite',
      defaultGenerationConfig: {
        maxOutputTokens: 96,
      },
      defaultTimeoutMs: 2_500,
      defaultOnDeviceTimeoutMs: 2_200,
      onDeviceTemperature: 0.1,
      onDeviceTopK: 5,
    },
  ],
  [
    'guardian-chat',
    {
      role: 'guardian-chat',
      defaultInferenceMode: DEFAULT_INFERENCE_MODE,
      defaultCloudModel: 'gemini-3.5-flash-lite',
      defaultGenerationConfig: {},
      defaultTimeoutMs: 45_000,
      defaultOnDeviceTimeoutMs: 5_200,
      onDeviceTemperature: 0.4,
      onDeviceTopK: 16,
    },
  ],
]);

export type DevicePerformanceTier = 'fast' | 'standard' | 'low';

/**
 * Estimates the device's compute tier from standard browser hardware hints
 * (`hardwareConcurrency` and `deviceMemory`) so on-device Nano timeouts
 * scale smoothly between fast desktops and lower-end laptops.
 */
export function detectDevicePerformanceTier(): DevicePerformanceTier {
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : undefined;
    const cores = typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 0;
    const memoryGb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : 0;

    if ((cores > 0 && cores <= 4) || (memoryGb > 0 && memoryGb <= 4)) {
      return 'low';
    }
    if (cores >= 10 || memoryGb >= 16) {
      return 'fast';
    }
  } catch {
    // Ignore restricted navigator access
  }
  return 'standard';
}

function clampMs(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Computes an adaptive on-device timeout for `prefer_on_device` mode using:
 * 1. Measured warm prompt latency EMA (if available),
 * 2. Cold vs. warm base-session state, and
 * 3. Device hardware tier fallback.
 */
export function computeAdaptiveOnDeviceTimeoutMs(
  role: AIRoleName,
  options: {
    isWarm: boolean;
    emaLatencyMs?: number;
    tier?: DevicePerformanceTier;
  }
): number {
  const tier = options.tier ?? detectDevicePerformanceTier();

  if (role === 'focus-decision') {
    if (!options.isWarm) {
      return tier === 'fast' ? 3_500 : tier === 'low' ? 6_500 : 4_800;
    }
    if (typeof options.emaLatencyMs === 'number' && Number.isFinite(options.emaLatencyMs)) {
      return clampMs(options.emaLatencyMs * 2.2 + 800, 2_000, 6_000);
    }
    return tier === 'fast' ? 2_200 : tier === 'low' ? 4_200 : 3_000;
  }

  if (role === 'goal-validation') {
    if (!options.isWarm) {
      return tier === 'fast' ? 2_200 : tier === 'low' ? 3_500 : 2_800;
    }
    if (typeof options.emaLatencyMs === 'number' && Number.isFinite(options.emaLatencyMs)) {
      return clampMs(options.emaLatencyMs * 2.0 + 600, 1_800, 3_500);
    }
    return tier === 'fast' ? 1_800 : tier === 'low' ? 2_800 : 2_200;
  }

  if (role === 'guardian-chat') {
    if (!options.isWarm) {
      return tier === 'fast' ? 4_500 : tier === 'low' ? 8_000 : 6_000;
    }
    if (typeof options.emaLatencyMs === 'number' && Number.isFinite(options.emaLatencyMs)) {
      return clampMs(options.emaLatencyMs * 2.2 + 1_200, 3_500, 9_000);
    }
    return tier === 'fast' ? 4_000 : tier === 'low' ? 7_000 : 5_200;
  }

  const fallbackCfg = getAIRoleConfig(role);
  return fallbackCfg.defaultOnDeviceTimeoutMs ?? fallbackCfg.defaultTimeoutMs;
}

export function registerAIRole(config: AIRoleConfig): void {
  roleRegistry.set(config.role, config);
}

export function getAIRoleConfig(role: AIRoleName): AIRoleConfig {
  const existing = roleRegistry.get(role);
  if (existing) return existing;

  return {
    role,
    defaultInferenceMode: DEFAULT_INFERENCE_MODE,
    defaultCloudModel: DEFAULT_CLOUD_MODEL,
    defaultGenerationConfig: {
      temperature: 0.3,
    },
    defaultTimeoutMs: 30_000,
    onDeviceTemperature: 0.3,
    onDeviceTopK: 8,
  };
}
