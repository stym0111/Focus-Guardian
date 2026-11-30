import { detectExecutionContext } from './config';
import type { AIExecutionContext, OnDeviceStatus } from './types';

export interface LocalModelCapabilities {
  status: OnDeviceStatus;
  executionContext: AIExecutionContext;
  apiSource: 'LanguageModel' | 'ai.languageModel' | 'none';
  supportsServiceWorker: boolean;
}

function getPromptApiProvider(): {
  api: any;
  apiSource: 'LanguageModel' | 'ai.languageModel' | 'none';
} {
  const g = globalThis as any;
  if (g.LanguageModel && typeof g.LanguageModel.availability === 'function') {
    return { api: g.LanguageModel, apiSource: 'LanguageModel' };
  }
  if (g.ai?.languageModel && typeof g.ai.languageModel.capabilities === 'function') {
    return { api: g.ai.languageModel, apiSource: 'ai.languageModel' };
  }
  return { api: null, apiSource: 'none' };
}

function normalizeAvailability(raw: unknown): OnDeviceStatus {
  if (raw === 'available' || raw === 'readily') return 'available';
  if (raw === 'downloadable' || raw === 'after-download') return 'downloadable';
  if (raw === 'downloading') return 'downloading';
  return 'unavailable';
}

/**
 * Checks local Chrome Prompt API (Gemini Nano) availability without triggering downloads.
 */
export async function checkOnDeviceAvailability(): Promise<OnDeviceStatus> {
  const caps = await getLocalModelDiagnostics();
  return caps.status;
}

export async function getLocalModelDiagnostics(): Promise<LocalModelCapabilities> {
  const executionContext = detectExecutionContext();
  const { api, apiSource } = getPromptApiProvider();

  if (!api) {
    return {
      status: 'unavailable',
      executionContext,
      apiSource: 'none',
      supportsServiceWorker: executionContext !== 'service_worker',
    };
  }

  try {
    if (apiSource === 'LanguageModel') {
      const raw = await api.availability({
        expectedInputs: [{ type: 'text' }],
        expectedOutputs: [{ type: 'text' }],
      });
      return {
        status: normalizeAvailability(raw),
        executionContext,
        apiSource,
        supportsServiceWorker: true,
      };
    }

    const legacyCaps = await api.capabilities();
    return {
      status: normalizeAvailability(legacyCaps?.available),
      executionContext,
      apiSource,
      supportsServiceWorker: executionContext !== 'service_worker',
    };
  } catch {
    return {
      status: 'unavailable',
      executionContext,
      apiSource,
      supportsServiceWorker: false,
    };
  }
}

/**
 * Triggers local Gemini Nano model download / session warmup when `downloadable` or `available`.
 * Note: Chrome Prompt API requires user activation (click/keypress) in a document context
 * when initiating a fresh model download.
 */
export async function initializeLocalModel(
  onProgress?: (progress0To1: number) => void
): Promise<OnDeviceStatus> {
  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return checkOnDeviceAvailability();
  }

  const current = await checkOnDeviceAvailability();
  if (current === 'unavailable') return 'unavailable';
  if (current === 'available') {
    onProgress?.(1);
    return 'available';
  }

  let session: any = null;
  try {
    session = await api.create({
      expectedInputs: [{ type: 'text' }],
      expectedOutputs: [{ type: 'text' }],
      monitor(m: any) {
        if (m && typeof m.addEventListener === 'function') {
          m.addEventListener('downloadprogress', (e: any) => {
            if (typeof e?.loaded === 'number') {
              onProgress?.(e.loaded);
            }
          });
        }
      },
    });
    onProgress?.(1);
    return 'available';
  } catch {
    return checkOnDeviceAvailability();
  } finally {
    if (session && typeof session.destroy === 'function') {
      try {
        session.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
