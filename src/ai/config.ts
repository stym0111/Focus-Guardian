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
export const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-2.5-flash-lite';
export const DEFAULT_VERTEX_LOCATION = 'us-central1';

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
  try {
    if (typeof process !== 'undefined' && process.env) {
      const raw = String(process.env.EXTENSION_DEV ?? '');
      if (raw === 'true') return true;
      if (raw === 'false') return false;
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
  const isDev = isExtensionDevBuild();
  if (!isDev) {
    return {
      enableDebugInDev: false,
      tokenEndpoint: readEnvVar('VITE_APPCHECK_TOKEN_ENDPOINT'),
    };
  }

  const debugFlag = readEnvVar('VITE_FIREBASE_ENABLE_APPCHECK_DEBUG') === 'true';
  const debugToken = readEnvVar('VITE_FIREBASE_APPCHECK_DEBUG_TOKEN');

  return {
    enableDebugInDev: debugFlag || Boolean(debugToken),
    debugToken,
    tokenEndpoint: readEnvVar('VITE_APPCHECK_TOKEN_ENDPOINT'),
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
      defaultCloudModel: 'gemini-2.5-flash-lite',
      defaultGenerationConfig: {
        temperature: 0.1,
        maxOutputTokens: 16,
      },
      defaultTimeoutMs: 12_000,
      defaultOnDeviceTimeoutMs: 8_000,
      onDeviceTemperature: 0.1,
      onDeviceTopK: 3,
    },
  ],
  [
    'goal-validation',
    {
      role: 'goal-validation',
      defaultInferenceMode: DEFAULT_INFERENCE_MODE,
      defaultCloudModel: 'gemini-2.5-flash-lite',
      defaultGenerationConfig: {
        temperature: 0.1,
        maxOutputTokens: 96,
      },
      defaultTimeoutMs: 6_500,
      defaultOnDeviceTimeoutMs: 5_000,
      onDeviceTemperature: 0.1,
      onDeviceTopK: 5,
    },
  ],
  [
    'guardian-chat',
    {
      role: 'guardian-chat',
      defaultInferenceMode: DEFAULT_INFERENCE_MODE,
      defaultCloudModel: 'gemini-2.5-flash-lite',
      defaultGenerationConfig: {
        temperature: 0.4,
      },
      defaultTimeoutMs: 45_000,
      onDeviceTemperature: 0.4,
      onDeviceTopK: 16,
    },
  ],
]);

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
