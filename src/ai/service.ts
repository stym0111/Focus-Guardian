import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  VertexAIBackend,
  InferenceMode,
  type AI,
  type Content,
  type GenerationConfig,
  type GenerativeModel,
  type Part,
  type UsageMetadata,
} from 'firebase/ai';
import { app, auth } from '../firebase';
import {
  ensureAppCheckInitialized,
  getAppCheckStatus,
} from './appCheck';
import {
  computeAdaptiveOnDeviceTimeoutMs,
  getAIRoleConfig,
  getConfiguredBackend,
  getConfiguredVertexLocation,
  normalizeCloudModel,
  normalizeInferencePreference,
  resolveOnDeviceOutputLanguage,
} from './config';
import {
  buildLanguageModelExpectedOptions,
  checkOnDeviceAvailability,
  clearOnDeviceSessionCache,
  evictBaseSessionByParams,
  getLocalModelDiagnostics,
  hasDirectLanguageModelApi,
  hasWarmBaseSession,
  initializeLocalModel,
  isAnyOnDeviceRequestActive,
  runOnDeviceLanguageModel,
  runOnDeviceLanguageModelStream,
  warmUpBaseSession,
  type BaseSessionKeyParams,
  type InitializeLocalModelOptions,
} from './localModel';
import {
  AIServiceError,
  type AIBackendKind,
  type AICloudModel,
  type AIGenerateRequest,
  type AIGenerateResult,
  type AIGenerateStreamCallbacks,
  type AIGenerationConfig,
  type AIInferencePreference,
  type AIRoleName,
  type AIUsageMetadata,
  type OnDeviceOutputLanguage,
  type OnDeviceStatus,
} from './types';

const aiClients = new Map<string, AI>();
const modelCache = new Map<string, GenerativeModel>();
const MAX_MODEL_CACHE_SIZE = 24;
const ON_DEVICE_CONSECUTIVE_FAILURE_THRESHOLD = 2;
const ON_DEVICE_TIMEOUT_BASE_COOLDOWN_MS = 15_000;
const ON_DEVICE_TIMEOUT_MAX_COOLDOWN_MS = 120_000;
const ON_DEVICE_ERROR_BASE_COOLDOWN_MS = 30_000;
const ON_DEVICE_ERROR_MAX_COOLDOWN_MS = 180_000;

interface OnDeviceFailureState {
  consecutiveFailures: number;
  cooldownUntil: number;
}

const onDeviceFailureByRole = new Map<string, OnDeviceFailureState>();
const onDeviceLatencyEmaByRole = new Map<string, number>();

function isOnDeviceCoolingDown(role: AIRoleName): boolean {
  const state = onDeviceFailureByRole.get(role);
  return Boolean(state && state.cooldownUntil > Date.now());
}

function recordOnDeviceSuccess(role: AIRoleName): void {
  onDeviceFailureByRole.delete(role);
}

function recordOnDeviceLatency(role: AIRoleName, latencyMs: number): void {
  if (!Number.isFinite(latencyMs) || latencyMs <= 0) return;
  const prev = onDeviceLatencyEmaByRole.get(role);
  const next = prev !== undefined ? Math.round(prev * 0.7 + latencyMs * 0.3) : Math.round(latencyMs);
  onDeviceLatencyEmaByRole.set(role, next);
}

function isTimeoutLikeError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof AIServiceError && err.code === 'TIMEOUT') return true;
  if (typeof err === 'object' && (err as any).name === 'TimeoutError') return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('timeout') || msg.includes('timed out');
}

function tripOnDeviceCooldown(
  role: AIRoleName,
  err?: unknown,
  sessionParams?: BaseSessionKeyParams,
  options?: { wasWarm?: boolean; cloudAuthAvailable?: boolean }
): void {
  const isTimeout = isTimeoutLikeError(err);
  // Do not black-list Nano after a cold-start timeout or when no signed-in cloud fallback exists.
  if (isTimeout && (!options?.wasWarm || options?.cloudAuthAvailable === false)) {
    return;
  }
  const prev = onDeviceFailureByRole.get(role);
  const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;

  let cooldownUntil = 0;
  if (consecutiveFailures >= ON_DEVICE_CONSECUTIVE_FAILURE_THRESHOLD) {
    const exponent = Math.min(4, consecutiveFailures - ON_DEVICE_CONSECUTIVE_FAILURE_THRESHOLD);
    const base = isTimeout ? ON_DEVICE_TIMEOUT_BASE_COOLDOWN_MS : ON_DEVICE_ERROR_BASE_COOLDOWN_MS;
    const cap = isTimeout ? ON_DEVICE_TIMEOUT_MAX_COOLDOWN_MS : ON_DEVICE_ERROR_MAX_COOLDOWN_MS;
    cooldownUntil = Date.now() + Math.min(cap, base * Math.pow(2, exponent));

    // Only evict this role's session after repeated non-timeout failures.
    if (!isTimeout && sessionParams) {
      evictBaseSessionByParams(sessionParams);
    }
  }

  onDeviceFailureByRole.set(role, { consecutiveFailures, cooldownUntil });
}

function getOrCreateAIClient(backendKind: AIBackendKind): AI {
  ensureAppCheckInitialized(app);

  const location = backendKind === 'vertex_ai' ? getConfiguredVertexLocation() : '';
  const cacheKey = `${backendKind}::${location}`;
  const existing = aiClients.get(cacheKey);
  if (existing) return existing;

  const backend =
    backendKind === 'vertex_ai'
      ? new VertexAIBackend(location)
      : new GoogleAIBackend();

  const client = getAI(app, { backend, useLimitedUseAppCheckTokens: true });
  aiClients.set(cacheKey, client);
  return client;
}

async function isCloudAuthAvailable(): Promise<boolean> {
  if (!auth) return true;
  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    return Boolean(auth.currentUser);
  } catch {
    return false;
  }
}

async function ensureFirebaseSignedIn(role: AIRoleName): Promise<void> {
  if (!auth) return;
  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
  }
  if (!auth.currentUser) {
    throw new AIServiceError(
      'AUTH_REQUIRED',
      'Sign in with Google to use Cloud Gemini AI.',
      { role }
    );
  }
}

export function mapInferencePreference(
  pref: AIInferencePreference = 'prefer_on_device'
): InferenceMode {
  switch (normalizeInferencePreference(pref)) {
    case 'only_on_device':
      return InferenceMode.ONLY_ON_DEVICE;
    case 'prefer_in_cloud':
      return InferenceMode.PREFER_IN_CLOUD;
    case 'prefer_on_device':
    default:
      return InferenceMode.PREFER_ON_DEVICE;
  }
}

function buildSDKGenerationConfig(
  merged: AIGenerationConfig,
  responseMode?: 'text' | 'json'
): GenerationConfig {
  const cfg: GenerationConfig = {};
  if (merged.maxOutputTokens !== undefined) cfg.maxOutputTokens = merged.maxOutputTokens;
  if (merged.stopSequences !== undefined) cfg.stopSequences = merged.stopSequences;
  if (merged.responseSchema !== undefined) cfg.responseSchema = merged.responseSchema;
  if (merged.responseJsonSchema !== undefined) cfg.responseJsonSchema = merged.responseJsonSchema;
  if (merged.thinkingConfig !== undefined) cfg.thinkingConfig = merged.thinkingConfig;

  if (responseMode === 'json' || merged.responseMimeType === 'application/json') {
    cfg.responseMimeType = 'application/json';
  } else if (merged.responseMimeType) {
    cfg.responseMimeType = merged.responseMimeType;
  }
  return cfg;
}

function buildModelCacheKey(parts: unknown[]): string {
  return JSON.stringify(parts, (_key, val) => {
    if (typeof val === 'function') return '[fn]';
    return val;
  });
}

function getOrCreateGenerativeModel(params: {
  backend: AIBackendKind;
  sdkMode: InferenceMode;
  cloudModel: AICloudModel;
  role: string;
  systemInstruction?: string;
  generationConfig: GenerationConfig;
  tools?: AIGenerateRequest['tools'];
  outputLanguage: OnDeviceOutputLanguage;
}): GenerativeModel {
  const {
    backend,
    sdkMode,
    cloudModel,
    role,
    systemInstruction,
    generationConfig,
    tools,
    outputLanguage,
  } = params;

  const key = buildModelCacheKey([
    backend,
    sdkMode,
    cloudModel,
    role,
    systemInstruction || '',
    generationConfig,
    tools?.map((t) => t.name) || [],
    outputLanguage,
  ]);

  const cached = modelCache.get(key);
  if (cached) return cached;

  const ai = getOrCreateAIClient(backend);
  const expectedLangOpts = buildLanguageModelExpectedOptions(outputLanguage);
  const includeOnDeviceParams = sdkMode !== InferenceMode.ONLY_IN_CLOUD;

  const model = getGenerativeModel(ai, {
    mode: sdkMode,
    inCloudParams: {
      model: cloudModel,
      ...(systemInstruction ? { systemInstruction } : {}),
      ...(tools && tools.length > 0 ? { tools: [{ functionDeclarations: tools }] } : {}),
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    },
    ...(includeOnDeviceParams
      ? {
          onDeviceParams: {
            createOptions: {
              ...expectedLangOpts,
              ...(systemInstruction
                ? {
                    initialPrompts: [
                      { role: 'system', content: [{ type: 'text', value: systemInstruction }] },
                    ],
                  }
                : {}),
            },
          },
        }
      : {}),
  });

  if (modelCache.size >= MAX_MODEL_CACHE_SIZE) {
    const oldestKey = modelCache.keys().next().value;
    if (oldestKey !== undefined) {
      modelCache.delete(oldestKey);
    }
  }
  modelCache.set(key, model);
  return model;
}

function buildContents(request: AIGenerateRequest): Content[] {
  if (request.contents && request.contents.length > 0) {
    return request.contents;
  }

  const contents: Content[] = [];
  if (request.messages && request.messages.length > 0) {
    for (const msg of request.messages) {
      if (msg.content) {
        contents.push(msg.content);
        continue;
      }
      const sdkRole = msg.role === 'assistant' ? 'model' : msg.role;
      contents.push({
        role: sdkRole,
        parts: [{ text: msg.text || '' }],
      });
    }
  }

  if (request.prompt && request.prompt.trim().length > 0) {
    contents.push({
      role: 'user',
      parts: [{ text: request.prompt }],
    });
  }

  if (contents.length === 0) {
    throw new AIServiceError(
      'INVALID_REQUEST',
      'AI request must provide non-empty prompt, messages, or contents.',
      { role: request.role }
    );
  }

  return contents;
}

function mapUsageMetadata(usage?: UsageMetadata): AIUsageMetadata | undefined {
  if (!usage) return undefined;
  return {
    promptTokens: usage.promptTokenCount,
    candidatesTokens: usage.candidatesTokenCount,
    totalTokens: usage.totalTokenCount,
    thoughtsTokens: usage.thoughtsTokenCount,
    cachedTokens: usage.cachedContentTokenCount,
  };
}

function extractResponseSource(response: unknown): 'on_device' | 'in_cloud' {
  const src = (response as any)?.inferenceSource;
  return src === 'on_device' ? 'on_device' : 'in_cloud';
}

function parseJsonSafely<T>(rawText: string): T | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    return undefined;
  }
}

function normalizeError(
  err: unknown,
  role?: string,
  onDeviceStatus?: OnDeviceStatus
): AIServiceError {
  if (err instanceof AIServiceError) {
    if (onDeviceStatus && !err.onDeviceStatus) {
      return new AIServiceError(err.code, err.message, {
        role: err.role ?? role,
        cause: err.causeError ?? err,
        onDeviceStatus,
      });
    }
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (
    (typeof err === 'object' && err !== null && (err as any).name === 'TimeoutError') ||
    lower.includes('timeout') ||
    lower.includes('timed out')
  ) {
    return new AIServiceError('TIMEOUT', message, { role, cause: err, onDeviceStatus });
  }
  if (
    lower.includes('sign in with google') ||
    lower.includes('unauthenticated') ||
    ((lower.includes('app check') || lower.includes('appcheck')) && lower.includes('401'))
  ) {
    return new AIServiceError('AUTH_REQUIRED', message, { role, cause: err, onDeviceStatus });
  }
  if (
    lower.includes('app check') ||
    lower.includes('appcheck') ||
    lower.includes('app-check') ||
    (lower.includes('401') && !lower.includes('api key'))
  ) {
    return new AIServiceError('APP_CHECK_REQUIRED', message, { role, cause: err, onDeviceStatus });
  }
  if (lower.includes('network') || lower.includes('failed to fetch') || lower.includes('offline')) {
    return new AIServiceError('NETWORK', message, { role, cause: err, onDeviceStatus });
  }
  if (
    lower.includes('unavailable') ||
    lower.includes('api_not_enabled') ||
    lower.includes('api-not-enabled') ||
    lower.includes('not available') ||
    lower.includes('permission_denied') ||
    lower.includes('api key') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return new AIServiceError('UNAVAILABLE', message, { role, cause: err, onDeviceStatus });
  }
  return new AIServiceError('UNKNOWN', message, { role, cause: err, onDeviceStatus });
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && (err as any).name === 'AbortError') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.toLowerCase().includes('aborted');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Generation aborted by user');
    err.name = 'AbortError';
    throw err;
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  onTimeout?: () => void
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new AIServiceError('TIMEOUT', `${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function runWithAbortableTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string,
  externalSignal?: AbortSignal
): Promise<T> {
  throwIfAborted(externalSignal);
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;

  try {
    const taskPromise = task(controller.signal);
    if (!hasTimeout) {
      return await taskPromise;
    }

    return await Promise.race([
      taskPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new AIServiceError('TIMEOUT', `${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (timedOut && !externalSignal?.aborted) {
      throw new AIServiceError('TIMEOUT', `${label} timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function resolveRequestParams(request: AIGenerateRequest, cloudAuthAvailable: boolean = true) {
  const roleCfg = getAIRoleConfig(request.role);
  const inferenceMode = normalizeInferencePreference(
    request.inferenceMode || roleCfg.defaultInferenceMode
  );
  const cloudModel = normalizeCloudModel(request.cloudModel || roleCfg.defaultCloudModel);
  const backend = request.backend || getConfiguredBackend();
  const systemInstruction = request.systemInstruction ?? roleCfg.defaultSystemInstruction;
  const timeoutMs = request.timeoutMs ?? roleCfg.defaultTimeoutMs;
  const outputLanguage = resolveOnDeviceOutputLanguage(request.outputLanguage);

  const onDeviceSessionParams: BaseSessionKeyParams = {
    outputLanguage,
    systemInstruction,
    temperature: roleCfg.onDeviceTemperature,
    topK: roleCfg.onDeviceTopK,
  };

  const isOnDeviceSessionWarm = hasWarmBaseSession(onDeviceSessionParams);
  const onDeviceTimeoutMs =
    request.timeoutMs ??
    computeAdaptiveOnDeviceTimeoutMs(request.role, {
      isWarm: isOnDeviceSessionWarm,
      emaLatencyMs: onDeviceLatencyEmaByRole.get(request.role),
      cloudAuthAvailable,
    });

  const mergedGenConfig: AIGenerationConfig = {
    ...(roleCfg.defaultGenerationConfig || {}),
    ...(request.generationConfig || {}),
  };
  const sdkGenConfig = buildSDKGenerationConfig(mergedGenConfig, request.responseMode);

  return {
    roleCfg,
    inferenceMode,
    cloudModel,
    backend,
    outputLanguage,
    systemInstruction,
    timeoutMs,
    onDeviceTimeoutMs,
    isOnDeviceSessionWarm,
    cloudAuthAvailable,
    onDeviceSessionParams,
    sdkGenConfig,
  };
}

/**
 * Centralized, role-agnostic AI service supporting both on-device Gemini Nano (Chrome Prompt API)
 * and cloud Gemini (Firebase AI Logic: Gemini Developer API or Vertex AI) with unified routing,
 * App Check setup, model caching, timeouts, and resilient fallback.
 */
export const aiService = {
  async generate<TJson = unknown>(
    request: AIGenerateRequest
  ): Promise<AIGenerateResult<TJson>> {
    const start = Date.now();
    throwIfAborted(request.signal);
    const cloudAuthAvailable = await isCloudAuthAvailable();
    throwIfAborted(request.signal);
    const resolved = resolveRequestParams(request, cloudAuthAvailable);
    const contents = buildContents(request);
    let lastOnDeviceStatus: OnDeviceStatus | undefined;

    const responseConstraint =
      request.generationConfig?.responseJsonSchema ||
      (request.responseMode === 'json' ||
      resolved.sdkGenConfig.responseMimeType === 'application/json'
        ? { type: 'object' }
        : undefined);

    const runDirectOnDevice = async (timeoutMs: number): Promise<string | null> => {
      if ((request.tools && request.tools.length > 0) || !hasDirectLanguageModelApi()) {
        return null;
      }
      const directRes = await runWithAbortableTimeout(
        (signal) =>
          runOnDeviceLanguageModel({
            contents,
            systemInstruction: resolved.systemInstruction,
            outputLanguage: resolved.outputLanguage,
            temperature: resolved.roleCfg.onDeviceTemperature,
            topK: resolved.roleCfg.onDeviceTopK,
            responseConstraint,
            signal,
            keepWarmingOnCallerAbort: !request.signal?.aborted,
          }),
        timeoutMs,
        `AI generate (${request.role})`,
        request.signal
      );

      if (directRes.ok) {
        recordOnDeviceSuccess(request.role);
        recordOnDeviceLatency(request.role, directRes.promptLatencyMs);
        return directRes.text;
      }
      if ('reason' in directRes && directRes.reason === 'unavailable') {
        lastOnDeviceStatus = directRes.status;
        if (resolved.inferenceMode === 'only_on_device') {
          throw new AIServiceError(
            'UNAVAILABLE',
            `On-device model is unavailable (${directRes.status || 'unavailable'}).`,
            { role: request.role, onDeviceStatus: directRes.status }
          );
        }
        return null;
      }
      return null;
    };

    const runCloudOnly = async () => {
      throwIfAborted(request.signal);
      await ensureFirebaseSignedIn(request.role);
      throwIfAborted(request.signal);
      const model = getOrCreateGenerativeModel({
        backend: resolved.backend,
        sdkMode: InferenceMode.ONLY_IN_CLOUD,
        cloudModel: resolved.cloudModel,
        role: request.role,
        systemInstruction: resolved.systemInstruction,
        generationConfig: resolved.sdkGenConfig,
        tools: request.tools,
        outputLanguage: resolved.outputLanguage,
      });

      const result = await runWithAbortableTimeout(
        (signal) => model.generateContent({ contents }, { signal }),
        resolved.timeoutMs,
        `AI generate (${request.role})`,
        request.signal
      );
      throwIfAborted(request.signal);
      return result.response;
    };

    let response: any = null;
    let directOnDeviceText: string | null = null;
    let fallbackUsed = false;
    let fallbackReason: string | undefined;

    const hasTools = Boolean(request.tools && request.tools.length > 0);
    const bypassOnDeviceDueToCooldown =
      resolved.inferenceMode === 'prefer_on_device' && isOnDeviceCoolingDown(request.role);
    const routeToolsDirectlyToCloud =
      hasTools && resolved.inferenceMode === 'prefer_on_device';

    if (bypassOnDeviceDueToCooldown || routeToolsDirectlyToCloud) {
      fallbackUsed = true;
      fallbackReason = routeToolsDirectlyToCloud
        ? 'Native tool calling routed to cloud'
        : 'On-device inference temporarily bypassed after repeated failures';
      try {
        response = await runCloudOnly();
      } catch (err) {
        if (isAbortError(err) && request.signal?.aborted) throw err;
        throw normalizeError(err, request.role);
      }
    } else if (
      resolved.inferenceMode === 'prefer_on_device' ||
      resolved.inferenceMode === 'only_on_device'
    ) {
      if (!hasDirectLanguageModelApi() || hasTools) {
        if (resolved.inferenceMode === 'only_on_device') {
          throw new AIServiceError(
            'UNAVAILABLE',
            hasTools
              ? 'On-device model does not support native function declarations.'
              : 'On-device model API is unavailable in this browser context.',
            { role: request.role }
          );
        }
        fallbackUsed = true;
        fallbackReason = hasTools
          ? 'Native tool calling routed to cloud'
          : 'On-device model API unavailable; routed to cloud';
        try {
          response = await runCloudOnly();
        } catch (err) {
          if (isAbortError(err) && request.signal?.aborted) throw err;
          throw normalizeError(err, request.role);
        }
      } else {
        let onDeviceFailed = false;
        try {
          directOnDeviceText = await runDirectOnDevice(
            resolved.inferenceMode === 'prefer_on_device'
              ? resolved.onDeviceTimeoutMs
              : resolved.timeoutMs
          );
        } catch (primaryErr) {
          onDeviceFailed = true;
          if (isAbortError(primaryErr) && request.signal?.aborted) throw primaryErr;
          const primaryNormalized = normalizeError(primaryErr, request.role, lastOnDeviceStatus);
          if (resolved.inferenceMode === 'prefer_on_device') {
            tripOnDeviceCooldown(request.role, primaryErr, resolved.onDeviceSessionParams, {
              wasWarm: resolved.isOnDeviceSessionWarm,
              cloudAuthAvailable: resolved.cloudAuthAvailable,
            });
            if (!resolved.cloudAuthAvailable) {
              throw primaryNormalized;
            }
            fallbackUsed = true;
            fallbackReason = primaryNormalized.message;
            console.warn(
              `[AI] On-device inference failed for role "${request.role}", falling back to cloud:`,
              fallbackReason
            );
            try {
              response = await runCloudOnly();
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              const normalizedFallback = normalizeError(
                fallbackErr,
                request.role,
                lastOnDeviceStatus
              );
              console.error(
                `[AI] Cloud fallback failed for role "${request.role}" (${normalizedFallback.code}):`,
                normalizedFallback.message
              );
              throw normalizedFallback;
            }
          } else {
            throw primaryNormalized;
          }
        }

        if (!onDeviceFailed && directOnDeviceText === null) {
          if (resolved.inferenceMode === 'prefer_on_device') {
            fallbackUsed = true;
            fallbackReason = 'On-device model unavailable or unsupported; routed to cloud';
            try {
              response = await runCloudOnly();
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              throw normalizeError(fallbackErr, request.role, lastOnDeviceStatus);
            }
          } else {
            throw new AIServiceError(
              'UNAVAILABLE',
              'On-device model is unavailable or request is unsupported on-device.',
              { role: request.role, onDeviceStatus: lastOnDeviceStatus }
            );
          }
        }
      }
    } else {
      try {
        response = await runCloudOnly();
      } catch (primaryErr) {
        if (isAbortError(primaryErr) && request.signal?.aborted) throw primaryErr;
        const primaryNormalized = normalizeError(primaryErr, request.role);

        if (resolved.inferenceMode === 'prefer_in_cloud' && !hasTools && hasDirectLanguageModelApi()) {
          const nanoStatus = await checkOnDeviceAvailability(resolved.outputLanguage);
          if (nanoStatus === 'available') {
            fallbackUsed = true;
            fallbackReason = primaryNormalized.message;
            console.warn(
              `[AI] Cloud inference failed for role "${request.role}", falling back to on-device Nano:`,
              fallbackReason
            );
            try {
              directOnDeviceText = await runDirectOnDevice(resolved.onDeviceTimeoutMs);
              if (directOnDeviceText === null) {
                throw primaryNormalized;
              }
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              throw fallbackErr instanceof AIServiceError ? fallbackErr : primaryNormalized;
            }
          } else {
            throw primaryNormalized;
          }
        } else {
          throw primaryNormalized;
        }
      }
    }

    let text = directOnDeviceText ?? '';
    if (directOnDeviceText === null && response) {
      try {
        text = response.text() || '';
      } catch {
        text = '';
      }
    }

    const source = directOnDeviceText !== null ? 'on_device' : extractResponseSource(response);
    const parsedJson =
      request.responseMode === 'json' ||
      resolved.sdkGenConfig.responseMimeType === 'application/json'
        ? parseJsonSafely<TJson>(text)
        : undefined;

    return {
      text,
      parsedJson,
      source,
      role: request.role,
      model: source === 'on_device' ? 'gemini-nano' : resolved.cloudModel,
      backend: resolved.backend,
      latencyMs: Date.now() - start,
      usage: response ? mapUsageMetadata(response?.usageMetadata) : undefined,
      fallbackUsed,
      fallbackReason,
      rawResponse: response,
    };
  },

  async generateStream<TJson = unknown>(
    request: AIGenerateRequest,
    callbacks?: AIGenerateStreamCallbacks
  ): Promise<AIGenerateResult<TJson>> {
    const start = Date.now();
    throwIfAborted(request.signal);
    const cloudAuthAvailable = await isCloudAuthAvailable();
    throwIfAborted(request.signal);
    const resolved = resolveRequestParams(request, cloudAuthAvailable);
    const contents = buildContents(request);
    let lastOnDeviceStatus: OnDeviceStatus | undefined;

    const responseConstraint =
      request.generationConfig?.responseJsonSchema ||
      (request.responseMode === 'json' ||
      resolved.sdkGenConfig.responseMimeType === 'application/json'
        ? { type: 'object' }
        : undefined);

    const runDirectOnDeviceStream = async (
      firstChunkTimeoutMs?: number,
      acquireTimeoutMs?: number
    ): Promise<string | null> => {
      if ((request.tools && request.tools.length > 0) || !hasDirectLanguageModelApi()) {
        return null;
      }
      const effectiveTotalTimeoutMs = Math.max(
        resolved.timeoutMs,
        (acquireTimeoutMs ?? 0) + (firstChunkTimeoutMs ?? 0),
        resolved.onDeviceTimeoutMs
      );
      const directRes = await runOnDeviceLanguageModelStream({
        contents,
        systemInstruction: resolved.systemInstruction,
        outputLanguage: resolved.outputLanguage,
        temperature: resolved.roleCfg.onDeviceTemperature,
        topK: resolved.roleCfg.onDeviceTopK,
        responseConstraint,
        acquireTimeoutMs,
        firstChunkTimeoutMs,
        totalTimeoutMs: effectiveTotalTimeoutMs,
        signal: request.signal,
        keepWarmingOnCallerAbort: !request.signal?.aborted,
        onChunk: (delta, acc) => {
          callbacks?.onChunk?.(delta, acc);
        },
      });

      if (directRes.ok) {
        recordOnDeviceSuccess(request.role);
        recordOnDeviceLatency(request.role, directRes.promptLatencyMs);
        return directRes.text;
      }
      if ('reason' in directRes && directRes.reason === 'unavailable') {
        lastOnDeviceStatus = directRes.status;
        if (resolved.inferenceMode === 'only_on_device') {
          throw new AIServiceError(
            'UNAVAILABLE',
            `On-device model is unavailable (${directRes.status || 'unavailable'}).`,
            { role: request.role, onDeviceStatus: directRes.status }
          );
        }
        return null;
      }
      return null;
    };

    const runStreamCloudOnly = async () => {
      throwIfAborted(request.signal);
      await ensureFirebaseSignedIn(request.role);
      throwIfAborted(request.signal);
      const model = getOrCreateGenerativeModel({
        backend: resolved.backend,
        sdkMode: InferenceMode.ONLY_IN_CLOUD,
        cloudModel: resolved.cloudModel,
        role: request.role,
        systemInstruction: resolved.systemInstruction,
        generationConfig: resolved.sdkGenConfig,
        tools: request.tools,
        outputLanguage: resolved.outputLanguage,
      });

      const streamController = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => streamController.abort();
      request.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const hasTimeout = Number.isFinite(resolved.timeoutMs) && resolved.timeoutMs > 0;
      let streamTimer: ReturnType<typeof setTimeout> | undefined;
      const armTimer = () => {
        if (streamTimer !== undefined) clearTimeout(streamTimer);
        if (!hasTimeout) return;
        streamTimer = setTimeout(() => {
          timedOut = true;
          streamController.abort();
        }, resolved.timeoutMs);
      };

      armTimer();
      try {
        const streamResult = await model.generateContentStream(
          { contents },
          { signal: streamController.signal }
        );

        let accumulated = '';
        for await (const chunk of streamResult.stream) {
          throwIfAborted(request.signal);
          if (timedOut) {
            throw new AIServiceError('TIMEOUT', `AI stream (${request.role}) timed out after ${resolved.timeoutMs}ms`);
          }
          armTimer();
          let delta = '';
          try {
            delta = chunk.text() || '';
          } catch {
            delta = '';
          }
          if (delta) {
            accumulated += delta;
            callbacks?.onChunk?.(delta, accumulated);
          }
        }

        throwIfAborted(request.signal);
        if (timedOut) {
          throw new AIServiceError('TIMEOUT', `AI stream (${request.role}) timed out after ${resolved.timeoutMs}ms`);
        }
        const aggregated = await withTimeout(
          streamResult.response,
          resolved.timeoutMs,
          `AI stream response (${request.role})`,
          () => {
            timedOut = true;
            streamController.abort();
          }
        );
        return { aggregated, accumulated };
      } catch (err) {
        if (timedOut && !request.signal?.aborted) {
          throw new AIServiceError('TIMEOUT', `AI stream (${request.role}) timed out after ${resolved.timeoutMs}ms`);
        }
        throw err;
      } finally {
        if (streamTimer !== undefined) clearTimeout(streamTimer);
        request.signal?.removeEventListener('abort', onExternalAbort);
      }
    };

    let aggregated: any = null;
    let directOnDeviceText: string | null = null;
    let accumulated = '';
    let fallbackUsed = false;
    let fallbackReason: string | undefined;

    const hasTools = Boolean(request.tools && request.tools.length > 0);
    const bypassOnDeviceDueToCooldown =
      resolved.inferenceMode === 'prefer_on_device' && isOnDeviceCoolingDown(request.role);
    const routeToolsDirectlyToCloud =
      hasTools && resolved.inferenceMode === 'prefer_on_device';

    if (bypassOnDeviceDueToCooldown || routeToolsDirectlyToCloud) {
      fallbackUsed = true;
      fallbackReason = routeToolsDirectlyToCloud
        ? 'Native tool calling routed to cloud'
        : 'On-device inference temporarily bypassed after repeated failures';
      callbacks?.onFallback?.(fallbackReason, 'in_cloud');
      try {
        const res = await runStreamCloudOnly();
        aggregated = res.aggregated;
        accumulated = res.accumulated;
      } catch (err) {
        if (isAbortError(err) && request.signal?.aborted) throw err;
        throw normalizeError(err, request.role);
      }
    } else if (
      resolved.inferenceMode === 'prefer_on_device' ||
      resolved.inferenceMode === 'only_on_device'
    ) {
      if (!hasDirectLanguageModelApi() || hasTools) {
        if (resolved.inferenceMode === 'only_on_device') {
          throw new AIServiceError(
            'UNAVAILABLE',
            hasTools
              ? 'On-device model does not support native function declarations.'
              : 'On-device model API is unavailable in this browser context.',
            { role: request.role }
          );
        }
        fallbackUsed = true;
        fallbackReason = hasTools
          ? 'Native tool calling routed to cloud'
          : 'On-device model API unavailable; routed to cloud';
        callbacks?.onFallback?.(fallbackReason, 'in_cloud');
        try {
          const res = await runStreamCloudOnly();
          aggregated = res.aggregated;
          accumulated = res.accumulated;
        } catch (err) {
          if (isAbortError(err) && request.signal?.aborted) throw err;
          throw normalizeError(err, request.role);
        }
      } else {
        let onDeviceStreamFailed = false;
        try {
          const effectiveFirstChunkTimeoutMs =
            request.firstChunkTimeoutMs ??
            (resolved.inferenceMode === 'prefer_on_device'
              ? resolved.onDeviceTimeoutMs
              : Math.max(resolved.onDeviceTimeoutMs * 2, 15_000));
          directOnDeviceText = await runDirectOnDeviceStream(
            effectiveFirstChunkTimeoutMs,
            effectiveFirstChunkTimeoutMs
          );
        } catch (primaryErr) {
          onDeviceStreamFailed = true;
          if (isAbortError(primaryErr) && request.signal?.aborted) throw primaryErr;
          const primaryNormalized = normalizeError(primaryErr, request.role, lastOnDeviceStatus);

          if (resolved.inferenceMode === 'prefer_on_device' && !accumulated.trim()) {
            tripOnDeviceCooldown(request.role, primaryErr, resolved.onDeviceSessionParams, {
              wasWarm: resolved.isOnDeviceSessionWarm,
              cloudAuthAvailable: resolved.cloudAuthAvailable,
            });
            if (!resolved.cloudAuthAvailable) {
              throw primaryNormalized;
            }
            fallbackUsed = true;
            fallbackReason = primaryNormalized.message;
            callbacks?.onFallback?.(fallbackReason, 'in_cloud');
            console.warn(
              `[AI] On-device stream failed for role "${request.role}", falling back to cloud:`,
              fallbackReason
            );
            try {
              const res = await runStreamCloudOnly();
              aggregated = res.aggregated;
              accumulated = res.accumulated;
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              const normalizedFallback = normalizeError(
                fallbackErr,
                request.role,
                lastOnDeviceStatus
              );
              console.error(
                `[AI] Cloud stream fallback failed for role "${request.role}" (${normalizedFallback.code}):`,
                normalizedFallback.message
              );
              throw normalizedFallback;
            }
          } else {
            throw primaryNormalized;
          }
        }

        if (!onDeviceStreamFailed) {
          if (directOnDeviceText !== null) {
            accumulated = directOnDeviceText;
          } else if (resolved.inferenceMode === 'prefer_on_device') {
            fallbackUsed = true;
            fallbackReason = 'On-device model unavailable or unsupported; routed to cloud';
            callbacks?.onFallback?.(fallbackReason, 'in_cloud');
            try {
              const res = await runStreamCloudOnly();
              aggregated = res.aggregated;
              accumulated = res.accumulated;
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              throw normalizeError(fallbackErr, request.role, lastOnDeviceStatus);
            }
          } else {
            throw new AIServiceError(
              'UNAVAILABLE',
              'On-device model is unavailable or request is unsupported on-device.',
              { role: request.role, onDeviceStatus: lastOnDeviceStatus }
            );
          }
        }
      }
    } else {
      try {
        const res = await runStreamCloudOnly();
        aggregated = res.aggregated;
        accumulated = res.accumulated;
      } catch (primaryErr) {
        if (isAbortError(primaryErr) && request.signal?.aborted) {
          throw primaryErr;
        }
        const primaryNormalized = normalizeError(primaryErr, request.role);

        if (
          resolved.inferenceMode === 'prefer_in_cloud' &&
          !hasTools &&
          !accumulated.trim() &&
          hasDirectLanguageModelApi()
        ) {
          const nanoStatus = await checkOnDeviceAvailability(resolved.outputLanguage);
          if (nanoStatus === 'available') {
            fallbackUsed = true;
            fallbackReason = primaryNormalized.message;
            callbacks?.onFallback?.(fallbackReason, 'on_device');
            console.warn(
              `[AI] Cloud stream failed for role "${request.role}", falling back to on-device Nano:`,
              fallbackReason
            );
            try {
              const fallbackTimeoutMs = request.firstChunkTimeoutMs ?? resolved.onDeviceTimeoutMs;
              directOnDeviceText = await runDirectOnDeviceStream(fallbackTimeoutMs, fallbackTimeoutMs);
              if (directOnDeviceText !== null) {
                accumulated = directOnDeviceText;
              } else {
                throw primaryNormalized;
              }
            } catch (fallbackErr) {
              if (isAbortError(fallbackErr) && request.signal?.aborted) throw fallbackErr;
              throw fallbackErr instanceof AIServiceError ? fallbackErr : primaryNormalized;
            }
          } else {
            throw primaryNormalized;
          }
        } else {
          throw primaryNormalized;
        }
      }
    }

    let finalText = accumulated;
    if (!finalText && aggregated) {
      try {
        finalText = aggregated.text() || '';
      } catch {
        finalText = '';
      }
    }

    const source = directOnDeviceText !== null ? 'on_device' : extractResponseSource(aggregated);
    const parsedJson =
      request.responseMode === 'json' ||
      resolved.sdkGenConfig.responseMimeType === 'application/json'
        ? parseJsonSafely<TJson>(finalText)
        : undefined;

    return {
      text: finalText,
      parsedJson,
      source,
      role: request.role,
      model: source === 'on_device' ? 'gemini-nano' : resolved.cloudModel,
      backend: resolved.backend,
      latencyMs: Date.now() - start,
      usage: aggregated ? mapUsageMetadata(aggregated?.usageMetadata) : undefined,
      fallbackUsed,
      fallbackReason,
      rawResponse: aggregated,
    };
  },

  async checkAvailability(): Promise<OnDeviceStatus> {
    return checkOnDeviceAvailability();
  },

  warmUpLocalModel(
    onProgressOrOptions?: ((progress0To1: number) => void) | InitializeLocalModelOptions
  ): Promise<OnDeviceStatus> {
    return initializeLocalModel(onProgressOrOptions).then((status) => {
      if (status === 'available') {
        onDeviceFailureByRole.clear();
      }
      return status;
    });
  },

  /**
   * Quietly pre-warms a role's base on-device session (using its exact prompt & params)
   * when the local model is already available, so the first live request avoids cold-start lag.
   */
  async prewarmRole(
    role: AIRoleName,
    systemInstruction?: string,
    outputLanguage?: OnDeviceOutputLanguage
  ): Promise<boolean> {
    if (isOnDeviceCoolingDown(role) || !hasDirectLanguageModelApi() || isAnyOnDeviceRequestActive()) {
      return false;
    }
    const roleCfg = getAIRoleConfig(role);
    return warmUpBaseSession({
      outputLanguage: resolveOnDeviceOutputLanguage(outputLanguage),
      systemInstruction: systemInstruction ?? roleCfg.defaultSystemInstruction,
      temperature: roleCfg.onDeviceTemperature,
      topK: roleCfg.onDeviceTopK,
    });
  },

  getAdaptiveOnDeviceTimeoutMs(
    role: AIRoleName,
    systemInstruction?: string,
    outputLanguage?: OnDeviceOutputLanguage
  ): number {
    const roleCfg = getAIRoleConfig(role);
    const isWarm = hasWarmBaseSession({
      outputLanguage: resolveOnDeviceOutputLanguage(outputLanguage),
      systemInstruction: systemInstruction ?? roleCfg.defaultSystemInstruction,
      temperature: roleCfg.onDeviceTemperature,
      topK: roleCfg.onDeviceTopK,
    });
    return computeAdaptiveOnDeviceTimeoutMs(role, {
      isWarm,
      emaLatencyMs: onDeviceLatencyEmaByRole.get(role),
    });
  },

  isRoleCoolingDown(role: AIRoleName): boolean {
    return isOnDeviceCoolingDown(role);
  },

  clearOnDeviceCooldowns(): void {
    onDeviceFailureByRole.clear();
  },

  clearModelCache(): void {
    modelCache.clear();
    clearOnDeviceSessionCache();
    onDeviceFailureByRole.clear();
    onDeviceLatencyEmaByRole.clear();
  },

  async getStatus() {
    ensureAppCheckInitialized(app);
    const local = await getLocalModelDiagnostics();
    return {
      backend: getConfiguredBackend(),
      appCheck: getAppCheckStatus(),
      localModel: local,
      cachedModelsCount: modelCache.size,
    };
  },
};

export function formatFriendlyAIError(err: unknown): {
  content: string;
  errorCode?: AIServiceError['code'];
  onDeviceStatus?: OnDeviceStatus;
} {
  if (err instanceof AIServiceError) {
    if (err.code === 'AUTH_REQUIRED') {
      if (err.onDeviceStatus === 'downloading') {
        return {
          content:
            'Local AI (Gemini Nano) is still finishing its one-time download in Chrome. Wait a moment and click Regenerate — or sign in with Google below for instant Cloud AI.',
          errorCode: err.code,
          onDeviceStatus: err.onDeviceStatus,
        };
      }
      if (err.onDeviceStatus === 'downloadable') {
        return {
          content:
            'Local AI (Gemini Nano) needs a one-time setup click before your first chat. Click Enable Local AI below — or sign in with Google for Cloud Gemini.',
          errorCode: err.code,
          onDeviceStatus: err.onDeviceStatus,
        };
      }
      return {
        content:
          'Sign in with Google to use Cloud Gemini AI, or switch to On-Device Only in Settings.',
        errorCode: err.code,
        onDeviceStatus: err.onDeviceStatus,
      };
    }
    if (err.code === 'APP_CHECK_REQUIRED') {
      return {
        content:
          'Cloud AI verification failed (App Check). Please sign in with Google or try again in a moment.',
        errorCode: err.code,
        onDeviceStatus: err.onDeviceStatus,
      };
    }
    if (err.code === 'TIMEOUT') {
      return {
        content: 'That took a bit too long to answer. Please try again.',
        errorCode: err.code,
        onDeviceStatus: err.onDeviceStatus,
      };
    }
    if (err.code === 'NETWORK') {
      return {
        content:
          'I could not reach the cloud AI service right now. Check your connection and try again.',
        errorCode: err.code,
        onDeviceStatus: err.onDeviceStatus,
      };
    }
    if (err.code === 'UNAVAILABLE') {
      return {
        content:
          'AI model is currently unavailable. Check your AI model preference or connection and try again.',
        errorCode: err.code,
        onDeviceStatus: err.onDeviceStatus,
      };
    }
    return {
      content: 'Something went wrong while generating a response. Please try again.',
      errorCode: err.code,
      onDeviceStatus: err.onDeviceStatus,
    };
  }
  return {
    content: 'Something went wrong while generating a response. Please try again.',
  };
}

export type { Part, Content };
