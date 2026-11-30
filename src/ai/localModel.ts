import type { Content } from 'firebase/ai';
import { detectExecutionContext, resolveOnDeviceOutputLanguage } from './config';
import type { AIExecutionContext, OnDeviceOutputLanguage, OnDeviceStatus } from './types';

export interface LocalModelCapabilities {
  status: OnDeviceStatus;
  executionContext: AIExecutionContext;
  apiSource: 'LanguageModel' | 'ai.languageModel' | 'none';
  supportsServiceWorker: boolean;
}

const MAX_BASE_SESSION_CACHE = 4;
const cachedBaseSessions = new Map<string, any>();
const inFlightBaseCreates = new Map<
  string,
  { promise: Promise<any>; waiters: number; controller: AbortController }
>();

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

export function hasDirectLanguageModelApi(): boolean {
  const { api, apiSource } = getPromptApiProvider();
  return Boolean(api && apiSource === 'LanguageModel' && typeof api.create === 'function');
}

export function clearOnDeviceSessionCache(): void {
  for (const session of cachedBaseSessions.values()) {
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
  cachedBaseSessions.clear();

  for (const entry of inFlightBaseCreates.values()) {
    try {
      entry.controller.abort();
    } catch {
      // Ignore abort errors
    }
  }
  inFlightBaseCreates.clear();
}

function evictBaseSession(cacheKey: string): void {
  const existing = cachedBaseSessions.get(cacheKey);
  if (existing) {
    cachedBaseSessions.delete(cacheKey);
    try {
      existing?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

function buildCreateOptions(params: {
  outputLanguage?: OnDeviceOutputLanguage;
  systemInstruction?: string;
  temperature?: number;
  topK?: number;
}) {
  const expectedLangOpts = buildLanguageModelExpectedOptions(params.outputLanguage);
  const hasTemp = params.temperature !== undefined;
  const hasTopK = params.topK !== undefined;
  return {
    ...expectedLangOpts,
    ...(params.systemInstruction
      ? {
          initialPrompts: [
            {
              role: 'system',
              content: [{ type: 'text', value: params.systemInstruction }],
            },
          ],
        }
      : {}),
    ...(hasTemp && hasTopK ? { temperature: params.temperature, topK: params.topK } : {}),
  };
}

function convertContentsToLanguageModelMessages(contents: Content[]): Array<{
  role: 'user' | 'assistant';
  content: Array<{ type: 'text'; value: string }>;
}> | null {
  const messages: Array<{
    role: 'user' | 'assistant';
    content: Array<{ type: 'text'; value: string }>;
  }> = [];

  for (const content of contents) {
    const textParts: Array<{ type: 'text'; value: string }> = [];
    for (const part of content.parts || []) {
      if ('functionResponse' in part || 'functionCall' in part || 'inlineData' in part || 'fileData' in part) {
        return null;
      }
      if (typeof part.text === 'string' && part.text.length > 0) {
        textParts.push({ type: 'text', value: part.text });
      }
    }
    if (textParts.length === 0) continue;
    messages.push({
      role: content.role === 'model' ? 'assistant' : 'user',
      content: textParts,
    });
  }

  return messages.length > 0 ? messages : null;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    const err = new Error('Operation aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function getOrCreateBaseSession(
  api: any,
  cacheKey: string,
  createOptions: Record<string, unknown>,
  signal?: AbortSignal
): Promise<any> {
  const cached = cachedBaseSessions.get(cacheKey);
  if (cached) {
    return cached;
  }

  let entry = inFlightBaseCreates.get(cacheKey);
  if (!entry) {
    const controller = new AbortController();
    const promise = (async () => {
      try {
        const session = await api.create({
          ...createOptions,
          signal: controller.signal,
        });
        if (cachedBaseSessions.size >= MAX_BASE_SESSION_CACHE) {
          const oldestKey = cachedBaseSessions.keys().next().value;
          if (oldestKey !== undefined) {
            evictBaseSession(oldestKey);
          }
        }
        cachedBaseSessions.set(cacheKey, session);
        return session;
      } finally {
        inFlightBaseCreates.delete(cacheKey);
      }
    })();
    entry = { promise, waiters: 0, controller };
    inFlightBaseCreates.set(cacheKey, entry);
  }

  entry.waiters += 1;
  try {
    return await raceWithAbort(entry.promise, signal);
  } catch (err) {
    entry.waiters -= 1;
    if (entry.waiters <= 0) {
      entry.controller.abort();
      inFlightBaseCreates.delete(cacheKey);
    }
    throw err;
  }
}

export type DirectOnDeviceResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'unavailable' | 'unsupported'; status?: OnDeviceStatus };

/**
 * Executes a single-turn text generation directly via Chrome's Prompt API (`LanguageModel`),
 * reusing and cloning a warm base session (preserving prefilled `systemInstruction` KV cache)
 * and passing `AbortSignal` so timed-out requests cancel cleanly without wedging Chrome's queue.
 */
export async function runOnDeviceLanguageModel(params: {
  contents: Content[];
  systemInstruction?: string;
  outputLanguage?: OnDeviceOutputLanguage;
  temperature?: number;
  topK?: number;
  signal?: AbortSignal;
}): Promise<DirectOnDeviceResult> {
  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return { ok: false, reason: 'unavailable', status: 'unavailable' };
  }

  const lmMessages = convertContentsToLanguageModelMessages(params.contents);
  if (!lmMessages) {
    return { ok: false, reason: 'unsupported' };
  }

  const createOptions = buildCreateOptions({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  const availabilityRaw = await raceWithAbort(
    api.availability(createOptions),
    params.signal
  );
  const status = normalizeAvailability(availabilityRaw);
  if (status !== 'available') {
    return { ok: false, reason: 'unavailable', status };
  }

  const cacheKey = JSON.stringify([
    resolveOnDeviceOutputLanguage(params.outputLanguage),
    params.systemInstruction || '',
    params.temperature ?? null,
    params.topK ?? null,
  ]);

  let baseSession = await getOrCreateBaseSession(api, cacheKey, createOptions, params.signal);
  let activeSession: any = null;
  let shouldDestroyActive = false;

  try {
    if (typeof baseSession.clone === 'function') {
      try {
        activeSession = await baseSession.clone({ signal: params.signal });
        shouldDestroyActive = true;
      } catch (cloneErr: any) {
        if (cloneErr?.name === 'AbortError' || params.signal?.aborted) {
          throw cloneErr;
        }
        // Stale or exhausted base session -> evict and recreate once
        evictBaseSession(cacheKey);
        baseSession = await getOrCreateBaseSession(api, cacheKey, createOptions, params.signal);
        if (typeof baseSession.clone === 'function') {
          activeSession = await baseSession.clone({ signal: params.signal });
          shouldDestroyActive = true;
        } else {
          activeSession = baseSession;
          shouldDestroyActive = false;
        }
      }
    } else {
      // If clone() is unavailable, evict after single use so conversation history does not accumulate
      cachedBaseSessions.delete(cacheKey);
      activeSession = baseSession;
      shouldDestroyActive = true;
    }

    const text = await activeSession.prompt(lmMessages, { signal: params.signal });
    return { ok: true, text: typeof text === 'string' ? text : String(text ?? '') };
  } catch (err) {
    // If prompt failed (e.g. session invalidated), evict cached base session cleanly
    if (!shouldDestroyActive) {
      evictBaseSession(cacheKey);
    }
    throw err;
  } finally {
    if (shouldDestroyActive && activeSession && typeof activeSession.destroy === 'function') {
      try {
        activeSession.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
