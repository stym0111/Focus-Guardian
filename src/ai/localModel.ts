import type { Content } from 'firebase/ai';
import { detectExecutionContext, resolveOnDeviceOutputLanguage } from './config';
import {
  clearRemoteWarmKeys,
  hasRemoteWarmKey,
  markRemoteWarmKey,
  prewarmSessionInOffscreen,
  runPromptInOffscreen,
  runStreamInOffscreen,
} from './offscreenBridge';
import type { AIExecutionContext, OnDeviceOutputLanguage, OnDeviceStatus } from './types';

export interface LocalModelCapabilities {
  status: OnDeviceStatus;
  executionContext: AIExecutionContext;
  apiSource: 'LanguageModel' | 'ai.languageModel' | 'none';
  supportsServiceWorker: boolean;
}

const MAX_BASE_SESSION_CACHE = 10;
const BASE_CREATE_SAFETY_TIMEOUT_MS = 25_000;
const MODEL_DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_ON_DEVICE_INPUT_TOKEN_BUDGET = 3_000;
const cachedBaseSessions = new Map<string, any>();
let activeLiveOnDeviceRequests = 0;

export function isAnyOnDeviceRequestActive(): boolean {
  return activeLiveOnDeviceRequests > 0;
}
const inFlightBaseCreates = new Map<
  string,
  { promise: Promise<any>; waiters: number; controller: AbortController }
>();
let inFlightDownload: {
  promise: Promise<OnDeviceStatus>;
  progressListeners: Set<(progress0To1: number) => void>;
} | null = null;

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

export interface InitializeLocalModelOptions {
  onProgress?: (progress0To1: number) => void;
  outputLanguage?: OnDeviceOutputLanguage;
  skipAvailabilityCheck?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Triggers local Gemini Nano model download / session warmup when `downloadable` or `available`.
 * Note: Chrome Prompt API requires user activation (click/keypress) in a document context
 * when initiating a fresh model download. Pass `skipAvailabilityCheck: true` when calling
 * directly inside a click handler whose availability was pre-checked on mount.
 */
export function initializeLocalModel(
  onProgressOrOptions?: ((progress0To1: number) => void) | InitializeLocalModelOptions,
  outputLanguageArg?: OnDeviceOutputLanguage
): Promise<OnDeviceStatus> {
  const opts: InitializeLocalModelOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions, outputLanguage: outputLanguageArg }
      : onProgressOrOptions || {};

  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return checkOnDeviceAvailability(opts.outputLanguage);
  }

  if (inFlightDownload) {
    if (opts.onProgress) {
      inFlightDownload.progressListeners.add(opts.onProgress);
    }
    return inFlightDownload.promise;
  }

  const progressListeners = new Set<(progress0To1: number) => void>();
  if (opts.onProgress) {
    progressListeners.add(opts.onProgress);
  }
  const emitProgress = (val: number) => {
    for (const listener of progressListeners) {
      try {
        listener(val);
      } catch {
        // Ignore progress listener errors
      }
    }
  };

  const runCreateSync = (): Promise<OnDeviceStatus> => {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timeoutMs = opts.timeoutMs ?? MODEL_DOWNLOAD_TIMEOUT_MS;
    const timeoutTimer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : undefined;

    const expectedOpts = buildLanguageModelExpectedOptions(opts.outputLanguage);
    let createPromise: Promise<any>;
    try {
      // Call api.create() synchronously before any await so user activation stays valid.
      createPromise = api.create({
        ...expectedOpts,
        signal: controller.signal,
        monitor(m: any) {
          if (m && typeof m.addEventListener === 'function') {
            m.addEventListener('downloadprogress', (e: any) => {
              if (typeof e?.loaded === 'number') {
                emitProgress(e.loaded);
              }
            });
          }
        },
      });
    } catch {
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      opts.signal?.removeEventListener('abort', onExternalAbort);
      return checkOnDeviceAvailability(opts.outputLanguage);
    }

    return Promise.resolve(createPromise)
      .then((session) => {
        if (session && typeof session.destroy === 'function') {
          try {
            session.destroy();
          } catch {
            // Ignore cleanup errors
          }
        }
        emitProgress(1);
        return 'available' as OnDeviceStatus;
      })
      .catch(() => checkOnDeviceAvailability(opts.outputLanguage))
      .finally(() => {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        opts.signal?.removeEventListener('abort', onExternalAbort);
      });
  };

  let downloadPromise: Promise<OnDeviceStatus>;
  if (opts.skipAvailabilityCheck) {
    downloadPromise = runCreateSync();
  } else {
    downloadPromise = (async () => {
      const current = await checkOnDeviceAvailability(opts.outputLanguage);
      if (current === 'unavailable') return 'unavailable';
      if (current === 'available') {
        emitProgress(1);
        return 'available';
      }
      return runCreateSync();
    })();
  }

  inFlightDownload = { promise: downloadPromise, progressListeners };
  downloadPromise.finally(() => {
    if (inFlightDownload?.promise === downloadPromise) {
      inFlightDownload = null;
    }
  });

  return downloadPromise;
}

export function hasDirectLanguageModelApi(): boolean {
  const { api, apiSource } = getPromptApiProvider();
  return Boolean(api && apiSource === 'LanguageModel' && typeof api.create === 'function');
}

export function clearOnDeviceSessionCache(): void {
  clearRemoteWarmKeys();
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

function touchBaseSession(cacheKey: string, session: any): void {
  cachedBaseSessions.delete(cacheKey);
  cachedBaseSessions.set(cacheKey, session);
}

function evictBaseSession(cacheKey: string): void {
  markRemoteWarmKey(cacheKey, false);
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

type LanguageModelMessage = {
  role: 'user' | 'assistant';
  content: Array<{ type: 'text'; value: string }>;
};

export function estimateOnDeviceTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.5);
}

function estimateMessageTokens(msg: LanguageModelMessage): number {
  let total = 4; // role/message framing overhead
  for (const part of msg.content) {
    total += estimateOnDeviceTokens(part.value);
  }
  return total;
}

function trimLanguageModelMessagesForBudget(
  messages: LanguageModelMessage[],
  systemInstruction: string | undefined,
  activeSession: any
): LanguageModelMessage[] {
  if (messages.length === 0) return messages;

  const hasSessionQuota =
    typeof activeSession?.inputQuota === 'number' &&
    Number.isFinite(activeSession.inputQuota) &&
    activeSession.inputQuota > 0;

  const rawAvailableBudget = hasSessionQuota
    ? activeSession.inputQuota -
      (typeof activeSession.inputUsage === 'number' ? activeSession.inputUsage : 0) -
      256
    : DEFAULT_ON_DEVICE_INPUT_TOKEN_BUDGET - estimateOnDeviceTokens(systemInstruction || '');

  const budgetTokens = Math.max(256, Math.floor(rawAvailableBudget));
  const latest = messages[messages.length - 1];
  const latestTokens = estimateMessageTokens(latest);

  if (latestTokens > budgetTokens) {
    const maxChars = Math.max(240, Math.floor((budgetTokens - 8) * 3.5));
    const joined = latest.content.map((p) => p.value).join('\n');
    return [
      {
        role: latest.role,
        content: [{ type: 'text', value: joined.slice(-maxChars) }],
      },
    ];
  }

  const kept: LanguageModelMessage[] = [latest];
  let usedTokens = latestTokens;

  for (let i = messages.length - 2; i >= 0; i--) {
    const msgTokens = estimateMessageTokens(messages[i]);
    if (usedTokens + msgTokens > budgetTokens) {
      break;
    }
    kept.unshift(messages[i]);
    usedTokens += msgTokens;
  }

  // Enforce user-first alternating roles for Prompt API sessions
  const normalized: LanguageModelMessage[] = [];
  for (const msg of kept) {
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === msg.role) {
      normalized[normalized.length - 1] = {
        role: prev.role,
        content: [...prev.content, ...msg.content],
      };
    } else {
      normalized.push(msg);
    }
  }
  while (normalized.length > 1 && normalized[0].role === 'assistant') {
    normalized.shift();
  }
  return normalized;
}

function isUnsupportedConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as any).name || '').toLowerCase();
  const msg = String((err as any).message || '').toLowerCase();
  return (
    name === 'notsupportederror' ||
    name === 'typeerror' ||
    msg.includes('responseconstraint') ||
    msg.includes('constraint')
  );
}

function convertContentsToLanguageModelMessages(contents: Content[]): LanguageModelMessage[] | null {
  const messages: LanguageModelMessage[] = [];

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
  const key = buildBaseSessionCacheKey(params);
  if (cachedBaseSessions.has(key)) return true;
  return detectExecutionContext() === 'service_worker' && hasRemoteWarmKey(key);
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
    touchBaseSession(cacheKey, cached);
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
  const cacheKey = buildBaseSessionCacheKey(params);

  if (detectExecutionContext() === 'service_worker') {
    const offscreenWarmed = await prewarmSessionInOffscreen(cacheKey, params);
    if (offscreenWarmed === true || (offscreenWarmed === false && !hasDirectLanguageModelApi())) {
      return offscreenWarmed;
    }
  }

  const existing = cachedBaseSessions.get(cacheKey);
  if (existing) {
    touchBaseSession(cacheKey, existing);
    return true;
  }

  // Never queue a fresh background session creation behind an active live request
  if (activeLiveOnDeviceRequests > 0) {
    return false;
  }

  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return false;
  }

  const expectedOpts = buildLanguageModelExpectedOptions(params.outputLanguage);
  const createOptions = buildCreateOptions(params);
  try {
    const rawStatus = await api.availability(expectedOpts);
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
  responseConstraint?: Record<string, unknown>;
  signal?: AbortSignal;
  keepWarmingOnCallerAbort?: boolean;
}): Promise<DirectOnDeviceResult> {
  const cacheKey = buildBaseSessionCacheKey({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  if (detectExecutionContext() === 'service_worker') {
    const offscreenResult = await runPromptInOffscreen(cacheKey, params);
    if (
      offscreenResult !== null &&
      (offscreenResult.ok ||
        ('reason' in offscreenResult && offscreenResult.reason === 'unsupported') ||
        !hasDirectLanguageModelApi())
    ) {
      return offscreenResult;
    }
  }

  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return { ok: false, reason: 'unavailable', status: 'unavailable' };
  }

  const lmMessages = convertContentsToLanguageModelMessages(params.contents);
  if (!lmMessages) {
    return { ok: false, reason: 'unsupported' };
  }

  const expectedOpts = buildLanguageModelExpectedOptions(params.outputLanguage);
  const createOptions = buildCreateOptions({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  const availabilityRaw = await raceWithAbort(
    api.availability(expectedOpts),
    params.signal
  );
  const status = normalizeAvailability(availabilityRaw);
  if (status !== 'available') {
    return { ok: false, reason: 'unavailable', status };
  }

  const wasWarm = cachedBaseSessions.has(cacheKey);
  const keepWarming = params.keepWarmingOnCallerAbort ?? true;

  let activeSession: any = null;
  let shouldDestroyActive = false;
  activeLiveOnDeviceRequests += 1;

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

    const boundedMessages = trimLanguageModelMessagesForBudget(
      lmMessages,
      params.systemInstruction,
      activeSession
    );

    const promptStart = Date.now();
    let text: unknown;
    if (params.responseConstraint) {
      try {
        text = await activeSession.prompt(boundedMessages, {
          signal: params.signal,
          responseConstraint: params.responseConstraint,
        });
      } catch (constraintErr) {
        if (params.signal?.aborted || !isUnsupportedConstraintError(constraintErr)) {
          throw constraintErr;
        }
        text = await activeSession.prompt(boundedMessages, { signal: params.signal });
      }
    } else {
      text = await activeSession.prompt(boundedMessages, { signal: params.signal });
    }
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
    activeLiveOnDeviceRequests = Math.max(0, activeLiveOnDeviceRequests - 1);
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
  responseConstraint?: Record<string, unknown>;
  acquireTimeoutMs?: number;
  firstChunkTimeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  keepWarmingOnCallerAbort?: boolean;
  onChunk?: (delta: string, accumulated: string) => void;
}): Promise<DirectOnDeviceResult> {
  const cacheKey = buildBaseSessionCacheKey({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  if (detectExecutionContext() === 'service_worker') {
    const offscreenResult = await runStreamInOffscreen(cacheKey, params);
    if (
      offscreenResult !== null &&
      (offscreenResult.ok ||
        ('reason' in offscreenResult && offscreenResult.reason === 'unsupported') ||
        !hasDirectLanguageModelApi())
    ) {
      return offscreenResult;
    }
  }

  const { api, apiSource } = getPromptApiProvider();
  if (!api || apiSource !== 'LanguageModel' || typeof api.create !== 'function') {
    return { ok: false, reason: 'unavailable', status: 'unavailable' };
  }

  const lmMessages = convertContentsToLanguageModelMessages(params.contents);
  if (!lmMessages) {
    return { ok: false, reason: 'unsupported' };
  }

  const expectedOpts = buildLanguageModelExpectedOptions(params.outputLanguage);
  const createOptions = buildCreateOptions({
    outputLanguage: params.outputLanguage,
    systemInstruction: params.systemInstruction,
    temperature: params.temperature,
    topK: params.topK,
  });

  const acquireController = new AbortController();
  const streamController = new AbortController();
  let timedOutReason: 'acquire' | 'first_chunk' | 'total' | null = null;
  const onExternalAbort = () => {
    acquireController.abort();
    streamController.abort();
  };
  params.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const effectiveAcquireTimeoutMs = params.acquireTimeoutMs ?? params.firstChunkTimeoutMs;
  let acquireTimer: ReturnType<typeof setTimeout> | undefined;
  let firstChunkTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;

  const clearAcquireTimer = () => {
    if (acquireTimer !== undefined) {
      clearTimeout(acquireTimer);
      acquireTimer = undefined;
    }
  };
  const clearFirstChunkTimer = () => {
    if (firstChunkTimer !== undefined) {
      clearTimeout(firstChunkTimer);
      firstChunkTimer = undefined;
    }
  };

  if (params.totalTimeoutMs && params.totalTimeoutMs > 0) {
    totalTimer = setTimeout(() => {
      timedOutReason = 'total';
      acquireController.abort();
      streamController.abort();
    }, params.totalTimeoutMs);
  }

  let activeSession: any = null;
  let shouldDestroyActive = false;
  activeLiveOnDeviceRequests += 1;

  try {
    if (params.signal?.aborted) {
      const abortErr = new Error('Generation aborted by user');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (effectiveAcquireTimeoutMs && effectiveAcquireTimeoutMs > 0) {
      acquireTimer = setTimeout(() => {
        timedOutReason = 'acquire';
        acquireController.abort();
      }, effectiveAcquireTimeoutMs);
    }

    const availabilityRaw = await raceWithAbort(
      api.availability(expectedOpts),
      acquireController.signal
    );
    const status = normalizeAvailability(availabilityRaw);
    if (status !== 'available') {
      clearAcquireTimer();
      return { ok: false, reason: 'unavailable', status };
    }

    const wasWarm = cachedBaseSessions.has(cacheKey);
    const acquired = await acquireActiveSession({
      api,
      cacheKey,
      createOptions,
      signal: acquireController.signal,
      keepWarmingOnCallerAbort: params.keepWarmingOnCallerAbort ?? true,
    });
    clearAcquireTimer();
    activeSession = acquired.activeSession;
    shouldDestroyActive = acquired.shouldDestroyActive;

    const boundedMessages = trimLanguageModelMessagesForBudget(
      lmMessages,
      params.systemInstruction,
      activeSession
    );

    // Start the first-token timer ONLY after the session is acquired so cold model load
    // never consumes the firstChunkTimeoutMs budget.
    if (params.firstChunkTimeoutMs && params.firstChunkTimeoutMs > 0) {
      firstChunkTimer = setTimeout(() => {
        timedOutReason = 'first_chunk';
        streamController.abort();
      }, params.firstChunkTimeoutMs);
    }

    const promptStart = Date.now();
    let accumulated = '';

    const runStreaming = (useConstraint: boolean) => {
      const promptOpts: Record<string, unknown> = { signal: streamController.signal };
      if (useConstraint && params.responseConstraint) {
        promptOpts.responseConstraint = params.responseConstraint;
      }
      return activeSession.promptStreaming(boundedMessages, promptOpts);
    };

    if (typeof activeSession.promptStreaming === 'function') {
      let stream: any;
      if (params.responseConstraint) {
        try {
          stream = runStreaming(true);
        } catch (constraintErr) {
          if (streamController.signal.aborted || !isUnsupportedConstraintError(constraintErr)) {
            throw constraintErr;
          }
          stream = runStreaming(false);
        }
      } else {
        stream = runStreaming(false);
      }

      const consumeStream = async (targetStream: any) => {
        const reader =
          typeof targetStream?.getReader === 'function' ? targetStream.getReader() : null;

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
        } else if (targetStream && typeof targetStream[Symbol.asyncIterator] === 'function') {
          for await (const chunk of targetStream) {
            const delta = typeof chunk === 'string' ? chunk : String(chunk ?? '');
            if (delta) {
              clearFirstChunkTimer();
              accumulated += delta;
              params.onChunk?.(delta, accumulated);
            }
          }
        }
      };

      try {
        await consumeStream(stream);
      } catch (streamErr) {
        if (
          params.responseConstraint &&
          !accumulated &&
          !streamController.signal.aborted &&
          isUnsupportedConstraintError(streamErr)
        ) {
          await consumeStream(runStreaming(false));
        } else {
          throw streamErr;
        }
      }
    } else {
      let text: unknown;
      if (params.responseConstraint) {
        try {
          text = await activeSession.prompt(boundedMessages, {
            signal: streamController.signal,
            responseConstraint: params.responseConstraint,
          });
        } catch (constraintErr) {
          if (streamController.signal.aborted || !isUnsupportedConstraintError(constraintErr)) {
            throw constraintErr;
          }
          text = await activeSession.prompt(boundedMessages, { signal: streamController.signal });
        }
      } else {
        text = await activeSession.prompt(boundedMessages, { signal: streamController.signal });
      }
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
        timedOutReason === 'acquire'
          ? `On-device session warmup timed out after ${effectiveAcquireTimeoutMs}ms`
          : timedOutReason === 'first_chunk'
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
    activeLiveOnDeviceRequests = Math.max(0, activeLiveOnDeviceRequests - 1);
    clearAcquireTimer();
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
