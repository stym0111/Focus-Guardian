import { detectExecutionContext, resolveOnDeviceOutputLanguage } from './config';
import type { AIExecutionContext, OnDeviceOutputLanguage, OnDeviceStatus } from './types';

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

export function buildLanguageModelExpectedOptions(outputLanguage?: OnDeviceOutputLanguage) {
  const lang = resolveOnDeviceOutputLanguage(outputLanguage);
  return {
    expectedInputs: [{ type: 'text' as const, languages: [lang] }],
    expectedOutputs: [{ type: 'text' as const, languages: [lang] }],
  };
}

/**
 * Checks local Chrome Prompt API (Gemini Nano) availability without triggering downloads.
 */
export async function checkOnDeviceAvailability(
  outputLanguage?: OnDeviceOutputLanguage
): Promise<OnDeviceStatus> {
  const caps = await getLocalModelDiagnostics(outputLanguage);
  return caps.status;
}

export async function getLocalModelDiagnostics(
  outputLanguage?: OnDeviceOutputLanguage
): Promise<LocalModelCapabilities> {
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
      const raw = await api.availability(buildLanguageModelExpectedOptions(outputLanguage));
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
  onProgress?: (progress0To1: number) => void,
  outputLanguage?: OnDeviceOutputLanguage
): Promise<OnDeviceStatus> {
  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return checkOnDeviceAvailability(outputLanguage);
  }

  const current = await checkOnDeviceAvailability(outputLanguage);
  if (current === 'unavailable') return 'unavailable';
  if (current === 'available') {
    onProgress?.(1);
    return 'available';
  }

  let session: any = null;
  try {
    session = await api.create({
      ...buildLanguageModelExpectedOptions(outputLanguage),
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
    return checkOnDeviceAvailability(outputLanguage);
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
