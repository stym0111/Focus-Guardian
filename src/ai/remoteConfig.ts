import {
  fetchAndActivate,
  getRemoteConfig,
  getValue,
  isSupported,
} from 'firebase/remote-config';
import { STORAGE_KEYS } from '../constants';
import { app } from '../firebase';
import {
  applyRemoteModelConfig,
  DEFAULT_CLOUD_MODEL,
  DEFAULT_MODEL_ALIASES,
  DEFAULT_SUPPORTED_CLOUD_MODELS,
  hydrateRemoteModelConfigFromStorage,
  isExtensionDevBuild,
  subscribeToRemoteModelStorageChanges,
} from './config';
import type { AIRemoteModelConfig, CloudModelMetadata } from './types';

export const REMOTE_CONFIG_KEYS = {
  DEFAULT_CLOUD_MODEL: 'ai_default_cloud_model',
  SUPPORTED_CLOUD_MODELS: 'ai_supported_cloud_models',
  MODEL_ALIASES: 'ai_model_aliases',
} as const;

let activeSyncPromise: Promise<AIRemoteModelConfig> | null = null;

function parseJsonSafe<T>(raw: string): T | null {
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Fetches Firebase Remote Config AI model settings from a browser window context,
 * updates the active in-memory config, and persists to `chrome.storage.local` so the
 * MV3 service worker reads the latest model config at 0ms without window dependencies.
 */
export async function syncAIRemoteConfig(): Promise<AIRemoteModelConfig> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    subscribeToRemoteModelStorageChanges();
    const cached = await hydrateRemoteModelConfigFromStorage();

    if (typeof window === 'undefined') {
      return cached;
    }

    try {
      const supported = await isSupported().catch(() => false);
      if (!supported) {
        return cached;
      }

      const rc = getRemoteConfig(app);
      rc.settings.minimumFetchIntervalMillis = isExtensionDevBuild() ? 60_000 : 3_600_000;
      rc.settings.fetchTimeoutMillis = 8_000;
      rc.defaultConfig = {
        [REMOTE_CONFIG_KEYS.DEFAULT_CLOUD_MODEL]: DEFAULT_CLOUD_MODEL,
        [REMOTE_CONFIG_KEYS.SUPPORTED_CLOUD_MODELS]: JSON.stringify(
          DEFAULT_SUPPORTED_CLOUD_MODELS
        ),
        [REMOTE_CONFIG_KEYS.MODEL_ALIASES]: JSON.stringify(DEFAULT_MODEL_ALIASES),
      };

      await fetchAndActivate(rc);

      const defaultModelRaw = getValue(rc, REMOTE_CONFIG_KEYS.DEFAULT_CLOUD_MODEL).asString().trim();
      const supportedRaw = getValue(rc, REMOTE_CONFIG_KEYS.SUPPORTED_CLOUD_MODELS).asString();
      const aliasesRaw = getValue(rc, REMOTE_CONFIG_KEYS.MODEL_ALIASES).asString();

      const parsedSupported = parseJsonSafe<CloudModelMetadata[] | string[]>(supportedRaw);
      const parsedAliases = parseJsonSafe<Record<string, string>>(aliasesRaw);

      const updated = applyRemoteModelConfig({
        defaultCloudModel: defaultModelRaw || undefined,
        supportedCloudModels: Array.isArray(parsedSupported)
          ? (parsedSupported as CloudModelMetadata[])
          : undefined,
        modelAliases:
          parsedAliases && typeof parsedAliases === 'object' ? parsedAliases : undefined,
        updatedAt: Date.now(),
      });

      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local
          .set({ [STORAGE_KEYS.AI_REMOTE_CONFIG]: updated })
          .catch(() => {});
      }

      return updated;
    } catch (err) {
      console.warn('[AI:RemoteConfig] Sync skipped; using cached/default model config:', err);
      return cached;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}
