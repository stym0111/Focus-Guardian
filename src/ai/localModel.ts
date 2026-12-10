import type { Content } from 'firebase/ai';
import { detectExecutionContext, resolveOnDeviceOutputLanguage } from './config';
import type { AIExecutionContext, OnDeviceOutputLanguage, OnDeviceStatus } from './types';

export interface LocalModelCapabilities {
  status: OnDeviceStatus;
  executionContext: AIExecutionContext;
  apiSource: 'LanguageModel' | 'ai.languageModel' | 'none';
  supportsServiceWorker: boolean;
}

const MAX_BASE_SESSION_CACHE = 2;
const BASE_CREATE_SAFETY_TIMEOUT_MS = 15_000;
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

export interface BaseSessionKeyParams {
  outputLanguage?: OnDeviceOutputLanguage;
  systemInstruction?: string;
  temperature?: number;
  topK?: number;
}

export function buildBaseSessionCacheKey(params: BaseSessionKeyParams): string {
  return JSON.stringify([
    resolveOnDeviceOutputLanguage(params.outputLanguage),
    params.systemInstruction || '',
    params.temperature ?? null,
    params.topK ?? null,
  ]);
}

export function hasWarmBaseSession(params: BaseSessionKeyParams): boolean {
  return cachedBaseSessions.has(buildBaseSessionCacheKey(params));
}

export function evictBaseSessionByParams(params: BaseSessionKeyParams): void {
  evictBaseSession(buildBaseSessionCacheKey(params));
}

async function getOrCreateBaseSession(
  api: any,
  cacheKey: string,
  createOptions: Record<string, unknown>,
  signal?: AbortSignal,
  keepWarmingOnCallerAbort: boolean = true
): Promise<any> {
  const cached = cachedBaseSessions.get(cacheKey);
  if (cached) {
    return cached;
  }

  let entry = inFlightBaseCreates.get(cacheKey);
  if (!entry) {
    const controller = new AbortController();
    const safetyTimer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors
      }
    }, BASE_CREATE_SAFETY_TIMEOUT_MS);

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
        clearTimeout(safetyTimer);
        inFlightBaseCreates.delete(cacheKey);
      }
    })();
    // Prevent unhandled rejection if caller already timed out and fell back to cloud
    promise.catch(() => {});
    entry = { promise, waiters: 0, controller };
    inFlightBaseCreates.set(cacheKey, entry);
  }

  entry.waiters += 1;
  try {
    return await raceWithAbort(entry.promise, signal);
  } catch (err) {
    entry.waiters -= 1;
    if (entry.waiters <= 0 && !keepWarmingOnCallerAbort) {
      entry.controller.abort();
      inFlightBaseCreates.delete(cacheKey);
    }
    throw err;
  }
}

/**
 * Quietly pre-warms a base on-device session ONLY when the model is already `available`
 * (never triggers a background download without user activation).
 */
export async function warmUpBaseSession(params: BaseSessionKeyParams): Promise<boolean> {
  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return false;
  }

  const cacheKey = buildBaseSessionCacheKey(params);
  if (cachedBaseSessions.has(cacheKey)) {
    return true;
  }

  const createOptions = buildCreateOptions(params);
  try {
    const rawStatus = await api.availability(createOptions);
    if (normalizeAvailability(rawStatus) !== 'available') {
      return false;
    }
    await getOrCreateBaseSession(api, cacheKey, createOptions, undefined, true);
    return cachedBaseSessions.has(cacheKey);
  } catch {
    return false;
  }
}

async function acquireActiveSession(params: {
  api: any;
  cacheKey: string;
  createOptions: Record<string, unknown>;
  signal?: AbortSignal;
  keepWarmingOnCallerAbort: boolean;
}): Promise<{ activeSession: any; shouldDestroyActive: boolean }> {
  let baseSession = await getOrCreateBaseSession(
    params.api,
    params.cacheKey,
    params.createOptions,
    params.signal,
    params.keepWarmingOnCallerAbort
  );

  if (typeof baseSession.clone === 'function') {
    try {
      const cloned = await baseSession.clone({ signal: params.signal });
      return { activeSession: cloned, shouldDestroyActive: true };
    } catch (cloneErr: any) {
      if (cloneErr?.name === 'AbortError' || params.signal?.aborted) {
        throw cloneErr;
      }
      evictBaseSession(params.cacheKey);
      baseSession = await getOrCreateBaseSession(
        params.api,
        params.cacheKey,
        params.createOptions,
        params.signal,
        params.keepWarmingOnCallerAbort
      );
      if (typeof baseSession.clone === 'function') {
        const cloned = await baseSession.clone({ signal: params.signal });
        return { activeSession: cloned, shouldDestroyActive: true };
      }
      return { activeSession: baseSession, shouldDestroyActive: false };
    }
  }

  cachedBaseSessions.delete(params.cacheKey);
  return { activeSession: baseSession, shouldDestroyActive: true };
}

export type DirectOnDeviceResult =
  | { ok: true; text: string; promptLatencyMs: number; wasWarm: boolean }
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
  keepWarmingOnCallerAbort?: boolean;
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

  const cacheKey = buildBaseSessionCacheKey({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });
  const wasWarm = cachedBaseSessions.has(cacheKey);
  const keepWarming = params.keepWarmingOnCallerAbort ?? true;

  let activeSession: any = null;
  let shouldDestroyActive = false;

  try {
    const acquired = await acquireActiveSession({
      api,
      cacheKey,
      createOptions,
      signal: params.signal,
      keepWarmingOnCallerAbort: keepWarming,
    });
    activeSession = acquired.activeSession;
    shouldDestroyActive = acquired.shouldDestroyActive;

    const promptStart = Date.now();
    const text = await activeSession.prompt(lmMessages, { signal: params.signal });
    return {
      ok: true,
      text: typeof text === 'string' ? text : String(text ?? ''),
      promptLatencyMs: Date.now() - promptStart,
      wasWarm,
    };
  } catch (err) {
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

/**
 * Streams a multi-turn or single-turn reply directly via Chrome's Prompt API (`LanguageModel`),
 * enforcing `firstChunkTimeoutMs` ONLY until the first token arrives so slow-but-steady
 * local generation is never cut off mid-sentence.
 */
export async function runOnDeviceLanguageModelStream(params: {
  contents: Content[];
  systemInstruction?: string;
  outputLanguage?: OnDeviceOutputLanguage;
  temperature?: number;
  topK?: number;
  firstChunkTimeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  keepWarmingOnCallerAbort?: boolean;
  onChunk?: (delta: string, accumulated: string) => void;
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

  const controller = new AbortController();
  let timedOutReason: 'first_chunk' | 'total' | null = null;
  const onExternalAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onExternalAbort, { once: true });

  let firstChunkTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;
  const clearFirstChunkTimer = () => {
    if (firstChunkTimer !== undefined) {
      clearTimeout(firstChunkTimer);
      firstChunkTimer = undefined;
    }
  };

  if (params.firstChunkTimeoutMs && params.firstChunkTimeoutMs > 0) {
    firstChunkTimer = setTimeout(() => {
      timedOutReason = 'first_chunk';
      controller.abort();
    }, params.firstChunkTimeoutMs);
  }
  if (params.totalTimeoutMs && params.totalTimeoutMs > 0) {
    totalTimer = setTimeout(() => {
      timedOutReason = 'total';
      controller.abort();
    }, params.totalTimeoutMs);
  }

  let activeSession: any = null;
  let shouldDestroyActive = false;
  const cacheKey = buildBaseSessionCacheKey({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  try {
    if (params.signal?.aborted) {
      const abortErr = new Error('Generation aborted by user');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const availabilityRaw = await raceWithAbort(
      api.availability(createOptions),
      controller.signal
    );
    const status = normalizeAvailability(availabilityRaw);
    if (status !== 'available') {
      return { ok: false, reason: 'unavailable', status };
    }

    const wasWarm = cachedBaseSessions.has(cacheKey);
    const acquired = await acquireActiveSession({
      api,
      cacheKey,
      createOptions,
      signal: controller.signal,
      keepWarmingOnCallerAbort: params.keepWarmingOnCallerAbort ?? true,
    });
    activeSession = acquired.activeSession;
    shouldDestroyActive = acquired.shouldDestroyActive;

    const promptStart = Date.now();
    let accumulated = '';

    if (typeof activeSession.promptStreaming === 'function') {
      const stream = activeSession.promptStreaming(lmMessages, { signal: controller.signal });
      const reader =
        typeof stream?.getReader === 'function'
          ? stream.getReader()
          : null;

      if (reader) {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            const delta = typeof value === 'string' ? value : String(value ?? '');
            if (delta) {
              clearFirstChunkTimer();
              accumulated += delta;
              params.onChunk?.(delta, accumulated);
            }
          }
        } finally {
          reader.releaseLock?.();
        }
      } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
        for await (const chunk of stream) {
          const delta = typeof chunk === 'string' ? chunk : String(chunk ?? '');
          if (delta) {
            clearFirstChunkTimer();
            accumulated += delta;
            params.onChunk?.(delta, accumulated);
          }
        }
      }
    } else {
      const text = await activeSession.prompt(lmMessages, { signal: controller.signal });
      clearFirstChunkTimer();
      accumulated = typeof text === 'string' ? text : String(text ?? '');
      if (accumulated) {
        params.onChunk?.(accumulated, accumulated);
      }
    }

    return {
      ok: true,
      text: accumulated,
      promptLatencyMs: Date.now() - promptStart,
      wasWarm,
    };
  } catch (err) {
    if (timedOutReason && !params.signal?.aborted) {
      const timeoutErr = new Error(
        timedOutReason === 'first_chunk'
          ? `On-device stream first token timed out after ${params.firstChunkTimeoutMs}ms`
          : `On-device stream timed out after ${params.totalTimeoutMs}ms`
      );
      timeoutErr.name = 'TimeoutError';
      throw timeoutErr;
    }
    if (!shouldDestroyActive) {
      evictBaseSession(cacheKey);
    }
    throw err;
  } finally {
    clearFirstChunkTimer();
    if (totalTimer !== undefined) clearTimeout(totalTimer);
    params.signal?.removeEventListener('abort', onExternalAbort);
    if (shouldDestroyActive && activeSession && typeof activeSession.destroy === 'function') {
      try {
        activeSession.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
