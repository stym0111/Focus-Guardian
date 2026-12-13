import type { Content } from 'firebase/ai';
import { detectExecutionContext } from './config';
import type { OnDeviceOutputLanguage, OnDeviceStatus } from './types';

export interface OffscreenBaseSessionParams {
  outputLanguage?: OnDeviceOutputLanguage;
  systemInstruction?: string;
  temperature?: number;
  topK?: number;
}

export type OffscreenRunResult =
  | { ok: true; text: string; promptLatencyMs: number; wasWarm: boolean }
  | { ok: false; reason: 'unavailable' | 'unsupported'; status?: OnDeviceStatus };

const knownRemoteWarmKeys = new Set<string>();

export function markRemoteWarmKey(cacheKey: string, isWarm: boolean): void {
  if (isWarm) {
    knownRemoteWarmKeys.add(cacheKey);
  } else {
    knownRemoteWarmKeys.delete(cacheKey);
  }
}

export function hasRemoteWarmKey(cacheKey: string): boolean {
  return knownRemoteWarmKeys.has(cacheKey);
}

export function clearRemoteWarmKeys(): void {
  knownRemoteWarmKeys.clear();
}

export async function hasActiveOffscreenDocument(): Promise<boolean> {
  if (detectExecutionContext() !== 'service_worker') return false;
  if (typeof chrome === 'undefined' || !chrome.runtime?.getContexts) return false;
  try {
    const offscreenUrl = chrome.runtime.getURL('offscreen.html');
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    const active = contexts.length > 0;
    if (!active) {
      knownRemoteWarmKeys.clear();
    }
    return active;
  } catch {
    return false;
  }
}

function makeAbortError(msg = 'Operation aborted'): Error {
  const err = new Error(msg);
  err.name = 'AbortError';
  return err;
}

function makeTimeoutError(msg: string): Error {
  const err = new Error(msg);
  err.name = 'TimeoutError';
  return err;
}

function reconstructOffscreenError(payload: { name?: string; message?: string } | undefined): Error {
  const msg = payload?.message || 'Offscreen AI execution failed';
  if (payload?.name === 'TimeoutError') return makeTimeoutError(msg);
  if (payload?.name === 'AbortError') return makeAbortError(msg);
  const err = new Error(msg);
  if (payload?.name) err.name = payload.name;
  return err;
}

export async function prewarmSessionInOffscreen(
  cacheKey: string,
  params: OffscreenBaseSessionParams
): Promise<boolean | null> {
  if (!(await hasActiveOffscreenDocument())) return null;
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return null;

  return new Promise<boolean | null>((resolve) => {
    try {
      chrome.runtime.sendMessage(
        {
          target: 'offscreen',
          type: 'OFFSCREEN_AI_PREWARM',
          params,
        },
        (res) => {
          if (chrome.runtime?.lastError || !res) {
            resolve(null);
            return;
          }
          const warmed = Boolean(res.warmed);
          if (warmed) {
            knownRemoteWarmKeys.add(cacheKey);
          }
          resolve(warmed);
        }
      );
    } catch {
      resolve(null);
    }
  });
}

export async function runPromptInOffscreen(
  cacheKey: string,
  params: {
    contents: Content[];
    systemInstruction?: string;
    outputLanguage?: OnDeviceOutputLanguage;
    temperature?: number;
    topK?: number;
    responseConstraint?: Record<string, unknown>;
    signal?: AbortSignal;
    keepWarmingOnCallerAbort?: boolean;
  }
): Promise<OffscreenRunResult | null> {
  if (!(await hasActiveOffscreenDocument())) return null;
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return null;
  if (params.signal?.aborted) throw makeAbortError();

  const requestId = `off_ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  return new Promise<OffscreenRunResult | null>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        chrome.runtime.sendMessage(
          { target: 'offscreen', type: 'OFFSCREEN_AI_ABORT', requestId },
          () => {
            void chrome.runtime?.lastError;
          }
        );
      } catch {
        // Ignore abort cleanup error
      }
      reject(makeAbortError());
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      chrome.runtime.sendMessage(
        {
          target: 'offscreen',
          type: 'OFFSCREEN_AI_PROMPT',
          requestId,
          params: {
            contents: params.contents,
            systemInstruction: params.systemInstruction,
            outputLanguage: params.outputLanguage,
            temperature: params.temperature,
            topK: params.topK,
            responseConstraint: params.responseConstraint,
            keepWarmingOnCallerAbort: params.keepWarmingOnCallerAbort,
          },
        },
        (res) => {
          params.signal?.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;

          if (chrome.runtime?.lastError || !res) {
            // Transport failure (e.g. offscreen closed mid-request) -> fall back to SW execution
            resolve(null);
            return;
          }
          if (res.error) {
            reject(reconstructOffscreenError(res.error));
            return;
          }
          const result = res.result as OffscreenRunResult | undefined;
          if (!result) {
            resolve(null);
            return;
          }
          if (result.ok) {
            knownRemoteWarmKeys.add(cacheKey);
          }
          resolve(result);
        }
      );
    } catch {
      params.signal?.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }
  });
}

export async function runStreamInOffscreen(
  cacheKey: string,
  params: {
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
  }
): Promise<OffscreenRunResult | null> {
  if (!(await hasActiveOffscreenDocument())) return null;
  if (typeof chrome === 'undefined' || !chrome.runtime?.connect) return null;
  if (params.signal?.aborted) throw makeAbortError('Generation aborted by user');

  return new Promise<OffscreenRunResult | null>((resolve, reject) => {
    let settled = false;
    let receivedAnyChunk = false;
    let port: chrome.runtime.Port;

    const cleanup = () => {
      params.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        port?.disconnect();
      } catch {
        // Ignore disconnect error
      }
      reject(makeAbortError('Generation aborted by user'));
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      port = chrome.runtime.connect({ name: 'offscreen-ai-stream' });
    } catch {
      cleanup();
      resolve(null);
      return;
    }

    port.onMessage.addListener((msg: any) => {
      if (settled || !msg) return;
      if (msg.type === 'CHUNK') {
        receivedAnyChunk = true;
        params.onChunk?.(String(msg.delta || ''), String(msg.accumulated || ''));
        return;
      }
      if (msg.type === 'DONE') {
        settled = true;
        cleanup();
        try {
          port.disconnect();
        } catch {
          // Ignore
        }
        const result = msg.result as OffscreenRunResult | undefined;
        if (result?.ok) {
          knownRemoteWarmKeys.add(cacheKey);
        }
        resolve(result ?? null);
        return;
      }
      if (msg.type === 'ERROR') {
        settled = true;
        cleanup();
        try {
          port.disconnect();
        } catch {
          // Ignore
        }
        reject(reconstructOffscreenError(msg.error));
      }
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      settled = true;
      cleanup();
      void chrome.runtime?.lastError;
      if (!receivedAnyChunk) {
        // Offscreen document wasn't ready or closed before streaming started -> fall back to SW
        resolve(null);
      } else {
        reject(new Error('Offscreen AI stream disconnected unexpectedly'));
      }
    });

    try {
      port.postMessage({
        type: 'RUN_STREAM',
        params: {
          contents: params.contents,
          systemInstruction: params.systemInstruction,
          outputLanguage: params.outputLanguage,
          temperature: params.temperature,
          topK: params.topK,
          responseConstraint: params.responseConstraint,
          acquireTimeoutMs: params.acquireTimeoutMs,
          firstChunkTimeoutMs: params.firstChunkTimeoutMs,
          totalTimeoutMs: params.totalTimeoutMs,
          keepWarmingOnCallerAbort: params.keepWarmingOnCallerAbort,
        },
      });
    } catch {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(null);
      }
    }
  });
}
