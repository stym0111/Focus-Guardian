import { STORAGE_KEYS } from '../constants';
import type {
  AIBackendKind,
  AICloudModel,
  AIExecutionContext,
  AIInferencePreference,
  AIRemoteModelConfig,
  AIRoleConfig,
  AIRoleName,
  CloudModelMetadata,
  OnDeviceOutputLanguage,
} from './types';

export const DEFAULT_INFERENCE_MODE: AIInferencePreference = 'prefer_on_device';

export function normalizeInferencePreference(raw?: string | null): AIInferencePreference {
  if (raw === 'only_on_device') return 'only_on_device';
  if (raw === 'prefer_in_cloud' || raw === 'only_in_cloud') return 'prefer_in_cloud';
  return DEFAULT_INFERENCE_MODE;
}
export const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-3.5-flash-lite';
export const DEFAULT_VERTEX_LOCATION = 'us-central1';

export const DEFAULT_SUPPORTED_CLOUD_MODELS: readonly CloudModelMetadata[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Fastest)',
    supportsThinkingBudgetZero: true,
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash (Higher reasoning)',
    supportsThinkingBudgetZero: true,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Flagship efficiency)',
    supportsThinkingBudgetZero: false,
  },
];

export const DEFAULT_MODEL_ALIASES: Record<string, string> = {
  'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-3.8-flash',
};

let activeRemoteModelConfig: AIRemoteModelConfig = {
  defaultCloudModel: DEFAULT_CLOUD_MODEL,
  supportedCloudModels: DEFAULT_SUPPORTED_CLOUD_MODELS.map((m) => ({ ...m })),
  modelAliases: { ...DEFAULT_MODEL_ALIASES },
  updatedAt: 0,
};

let remoteConfigSubscribed = false;
const remoteConfigListeners = new Set<(cfg: AIRemoteModelConfig) => void>();

// Public Cloudflare Worker URL for App Check CustomProvider (contains NO secrets).
// After deploying `worker/`, paste your `https://focus-guardian-appcheck.<your-subdomain>.workers.dev/appcheck-token`
// URL here (or set `VITE_APPCHECK_TOKEN_ENDPOINT` in `.env` to override locally).
export const DEFAULT_APPCHECK_TOKEN_ENDPOINT = 'https://focus-guardian-appcheck.satyam-73210.workers.dev/appcheck-token';

function sanitizeSupportedModels(raw: unknown): CloudModelMetadata[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CloudModelMetadata[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const builtin = DEFAULT_SUPPORTED_CLOUD_MODELS.find((m) => m.id === id);
      out.push(
        builtin
          ? { ...builtin }
          : {
              id,
              label: id,
              supportsThinkingBudgetZero: id.includes('flash'),
            }
      );
      continue;
    }
    if (item && typeof item === 'object' && typeof (item as any).id === 'string') {
      const id = (item as any).id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const builtin = DEFAULT_SUPPORTED_CLOUD_MODELS.find((m) => m.id === id);
      const label =
        typeof (item as any).label === 'string' && (item as any).label.trim()
          ? (item as any).label.trim()
          : builtin?.label || id;
      const supportsThinkingBudgetZero =
        typeof (item as any).supportsThinkingBudgetZero === 'boolean'
          ? (item as any).supportsThinkingBudgetZero
          : builtin?.supportsThinkingBudgetZero ?? id.includes('flash');
      out.push({ id, label, supportsThinkingBudgetZero });
    }
  }
  return out;
}

export function applyRemoteModelConfig(
  incoming?: Partial<AIRemoteModelConfig> | null
): AIRemoteModelConfig {
  const models = sanitizeSupportedModels(incoming?.supportedCloudModels);
  const supportedCloudModels =
    models.length > 0
      ? models
      : DEFAULT_SUPPORTED_CLOUD_MODELS.map((m) => ({ ...m }));

  const mergedAliases: Record<string, string> = { ...DEFAULT_MODEL_ALIASES };
  if (incoming?.modelAliases && typeof incoming.modelAliases === 'object') {
    for (const [k, v] of Object.entries(incoming.modelAliases)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        mergedAliases[k.trim()] = v.trim();
      }
    }
  }

  const candidateDefault =
    typeof incoming?.defaultCloudModel === 'string' ? incoming.defaultCloudModel.trim() : '';
  const aliasedDefault = candidateDefault ? mergedAliases[candidateDefault] || candidateDefault : '';
  const hasCandidateInSupported =
    Boolean(aliasedDefault) && supportedCloudModels.some((m) => m.id === aliasedDefault);

  const defaultCloudModel = hasCandidateInSupported
    ? aliasedDefault
    : supportedCloudModels.some((m) => m.id === DEFAULT_CLOUD_MODEL)
    ? DEFAULT_CLOUD_MODEL
    : supportedCloudModels[0]?.id || DEFAULT_CLOUD_MODEL;

  activeRemoteModelConfig = {
    defaultCloudModel,
    supportedCloudModels,
    modelAliases: mergedAliases,
    updatedAt: typeof incoming?.updatedAt === 'number' ? incoming.updatedAt : Date.now(),
  };

  for (const listener of remoteConfigListeners) {
    try {
      listener(activeRemoteModelConfig);
    } catch {
      // Ignore listener errors
    }
  }

  return activeRemoteModelConfig;
}

export function getRemoteModelConfigSnapshot(): AIRemoteModelConfig {
  return activeRemoteModelConfig;
}

export function subscribeRemoteModelConfig(
  listener: (cfg: AIRemoteModelConfig) => void
): () => void {
  remoteConfigListeners.add(listener);
  return () => {
    remoteConfigListeners.delete(listener);
  };
}

export async function hydrateRemoteModelConfigFromStorage(): Promise<AIRemoteModelConfig> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const res = await chrome.storage.local.get([STORAGE_KEYS.AI_REMOTE_CONFIG]);
      const cached = res?.[STORAGE_KEYS.AI_REMOTE_CONFIG] as Partial<AIRemoteModelConfig> | undefined;
      if (cached && typeof cached === 'object') {
        return applyRemoteModelConfig(cached);
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return activeRemoteModelConfig;
}

export function subscribeToRemoteModelStorageChanges(): void {
  if (remoteConfigSubscribed) return;
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    remoteConfigSubscribed = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName && areaName !== 'local') return;
      const change = changes[STORAGE_KEYS.AI_REMOTE_CONFIG];
      if (change?.newValue && typeof change.newValue === 'object') {
        applyRemoteModelConfig(change.newValue as Partial<AIRemoteModelConfig>);
      }
    });
  }
}

export function getDefaultCloudModel(): AICloudModel {
  return activeRemoteModelConfig.defaultCloudModel || DEFAULT_CLOUD_MODEL;
}

export function getSupportedCloudModels(): CloudModelMetadata[] {
  return activeRemoteModelConfig.supportedCloudModels;
}

export function isSupportedCloudModel(raw?: string | null): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const trimmed = raw.trim();
  const mapped = activeRemoteModelConfig.modelAliases[trimmed] || trimmed;
  return activeRemoteModelConfig.supportedCloudModels.some((m) => m.id === mapped);
}

export function supportsZeroThinkingBudget(modelId?: string | null): boolean {
  const normalized = normalizeCloudModel(modelId);
  const entry = activeRemoteModelConfig.supportedCloudModels.find((m) => m.id === normalized);
  if (entry && typeof entry.supportsThinkingBudgetZero === 'boolean') {
    return entry.supportsThinkingBudgetZero;
  }
  return normalized === 'gemini-3.5-flash-lite' || normalized === 'gemini-3.8-flash';
}

export function normalizeCloudModel(raw?: string | null): AICloudModel {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      const mapped = activeRemoteModelConfig.modelAliases[trimmed] || trimmed;
      if (activeRemoteModelConfig.supportedCloudModels.some((m) => m.id === mapped)) {
        return mapped;
      }
    }
  }
  return getDefaultCloudModel();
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
        maxOutputTokens: 64,
      },
      defaultTimeoutMs: 8_000,
      defaultOnDeviceTimeoutMs: 3_200,
      onDeviceTemperature: 0.55,
      onDeviceTopK: 16,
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
    cloudAuthAvailable?: boolean;
  }
): number {
  const tier = options.tier ?? detectDevicePerformanceTier();
  const hasCloudFallback = options.cloudAuthAvailable !== false;

  if (role === 'focus-decision') {
    if (!options.isWarm) {
      if (!hasCloudFallback) {
        return tier === 'fast' ? 14_000 : tier === 'low' ? 22_000 : 18_000;
      }
      return tier === 'fast' ? 4_500 : tier === 'low' ? 7_500 : 6_000;
    }
    if (typeof options.emaLatencyMs === 'number' && Number.isFinite(options.emaLatencyMs)) {
      return clampMs(options.emaLatencyMs * 2.2 + 800, 2_000, 6_000);
    }
    return tier === 'fast' ? 2_200 : tier === 'low' ? 4_200 : 3_000;
  }

  if (role === 'goal-validation') {
    if (!options.isWarm) {
      if (!hasCloudFallback) {
        return tier === 'fast' ? 8_000 : tier === 'low' ? 12_000 : 10_000;
      }
      return tier === 'fast' ? 2_500 : tier === 'low' ? 4_000 : 3_200;
    }
    if (typeof options.emaLatencyMs === 'number' && Number.isFinite(options.emaLatencyMs)) {
      return clampMs(options.emaLatencyMs * 2.0 + 600, 1_800, 3_500);
    }
    return tier === 'fast' ? 1_800 : tier === 'low' ? 2_800 : 2_200;
  }

  if (role === 'guardian-chat') {
    if (!options.isWarm) {
      if (!hasCloudFallback) {
        return tier === 'fast' ? 16_000 : tier === 'low' ? 24_000 : 20_000;
      }
      return tier === 'fast' ? 7_000 : tier === 'low' ? 11_000 : 9_000;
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
  if (existing) {
    return {
      ...existing,
      defaultCloudModel:
        existing.defaultCloudModel === DEFAULT_CLOUD_MODEL
          ? getDefaultCloudModel()
          : normalizeCloudModel(existing.defaultCloudModel),
    };
  }

  return {
    role,
    defaultInferenceMode: DEFAULT_INFERENCE_MODE,
    defaultCloudModel: getDefaultCloudModel(),
    defaultGenerationConfig: {},
    defaultTimeoutMs: 30_000,
    onDeviceTemperature: 0.3,
    onDeviceTopK: 8,
  };
}
