import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearOnDeviceSessionCache,
  hasWarmBaseSession,
  runOnDeviceLanguageModelStream,
  warmUpBaseSession,
} from '../src/ai/localModel.ts';
import { prewarmFocusDecisionModel } from '../src/ai/focusDecision.ts';
import { runGuardianOrchestratorTurn } from '../src/ai/guardian/orchestrator.ts';
import {
  CLASSIFIER_STAGE1_SYSTEM_PROMPT,
  CLASSIFIER_SYSTEM_PROMPT,
  GOAL_VALIDATION_SYSTEM_PROMPT,
} from '../src/ai/prompts.ts';
import { computeAdaptiveOnDeviceTimeoutMs, getAIRoleConfig } from '../src/ai/config.ts';
import { aiService } from '../src/ai/service.ts';
import { AIServiceError, type AIGenerateRequest, type AIGenerateResult } from '../src/ai/types.ts';
import type { GuardianToolEnv } from '../src/ai/guardian/types.ts';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('runOnDeviceLanguageModelStream separates session creation from firstChunkTimeoutMs', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  clearOnDeviceSessionCache();

  try {
    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async () => {
        // Cold load takes 90ms (almost all of a 100ms firstChunkTimeoutMs)
        await sleep(90);
        return {
          inputQuota: 4096,
          inputUsage: 0,
          clone: async () => ({
            inputQuota: 4096,
            inputUsage: 0,
            destroy: () => {},
            promptStreaming: () => ({
              async *[Symbol.asyncIterator]() {
                // First token takes 60ms AFTER session creation (total 150ms > 100ms)
                await sleep(60);
                yield 'Hello ';
                yield 'world';
              },
            }),
          }),
          destroy: () => {},
        };
      },
    };

    const res = await runOnDeviceLanguageModelStream({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      systemInstruction: 'Test system prompt',
      acquireTimeoutMs: 180,
      firstChunkTimeoutMs: 110,
      totalTimeoutMs: 500,
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.text, 'Hello world');
    }
  } finally {
    clearOnDeviceSessionCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});

test('runOnDeviceLanguageModelStream times out if first token stalls after session creation', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  clearOnDeviceSessionCache();

  try {
    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        inputQuota: 4096,
        inputUsage: 0,
        clone: async () => ({
          inputQuota: 4096,
          inputUsage: 0,
          destroy: () => {},
          promptStreaming: (_msgs: any, opts: { signal?: AbortSignal }) => ({
            async *[Symbol.asyncIterator]() {
              await new Promise((_resolve, reject) => {
                opts?.signal?.addEventListener(
                  'abort',
                  () => {
                    const err = new Error('Aborted');
                    err.name = 'AbortError';
                    reject(err);
                  },
                  { once: true }
                );
              });
            },
          }),
        }),
        destroy: () => {},
      }),
    };

    await assert.rejects(
      () =>
        runOnDeviceLanguageModelStream({
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          systemInstruction: 'Stall system prompt',
          acquireTimeoutMs: 200,
          firstChunkTimeoutMs: 60,
          totalTimeoutMs: 2_000,
        }),
      (err: any) => err?.name === 'TimeoutError' && String(err?.message).includes('first token')
    );
  } finally {
    clearOnDeviceSessionCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});

test('prewarmFocusDecisionModel warms 1-pass, stage-1, and goal-validation prompts without eviction', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  clearOnDeviceSessionCache();

  try {
    let createCount = 0;
    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async () => {
        createCount++;
        return {
          destroy: () => {},
          clone: async () => ({ destroy: () => {} }),
        };
      },
    };

    await prewarmFocusDecisionModel('prefer_on_device');

    const focusCfg = getAIRoleConfig('focus-decision');
    const goalCfg = getAIRoleConfig('goal-validation');

    assert.equal(createCount, 3);
    assert.equal(
      hasWarmBaseSession({
        outputLanguage: 'en',
        systemInstruction: CLASSIFIER_SYSTEM_PROMPT,
        temperature: focusCfg.onDeviceTemperature,
        topK: focusCfg.onDeviceTopK,
      }),
      true
    );
    assert.equal(
      hasWarmBaseSession({
        outputLanguage: 'en',
        systemInstruction: CLASSIFIER_STAGE1_SYSTEM_PROMPT,
        temperature: focusCfg.onDeviceTemperature,
        topK: focusCfg.onDeviceTopK,
      }),
      true
    );
    assert.equal(
      hasWarmBaseSession({
        outputLanguage: 'en',
        systemInstruction: GOAL_VALIDATION_SYSTEM_PROMPT,
        temperature: goalCfg.onDeviceTemperature,
        topK: goalCfg.onDeviceTopK,
      }),
      true
    );
  } finally {
    clearOnDeviceSessionCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});

test('prefer_on_device tool turn passes bounded firstChunkTimeoutMs instead of leaking 45s timeout', async () => {
  const captured: AIGenerateRequest[] = [];
  const env: GuardianToolEnv = {
    now: () => 1_700_000_000_000,
    sites: [],
    focusHistory: [],
    settings: { strictMode: false, stayInControl: false, theme: 'dark', aiInferenceMode: 'prefer_on_device' } as any,
    guardianSession: null,
    focusSession: null,
    pendingAppeal: null,
    updateSettings: () => {},
    onStartGuardianSession: async () => {},
    onEndGuardianSession: async () => {},
    onGrantBreak: async () => {},
    onOverrideSite: async () => {},
  };

  await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'Switch theme to light',
      mode: 'balanced',
      env,
      inferenceMode: 'prefer_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        captured.push(req);
        return {
          text:
            captured.length === 1
              ? '[[TOOL:{"name":"update_settings","args":{"settingId":"appearance-theme","value":"light"}}]]'
              : 'Switched your theme to light.',
          source: 'on_device',
          role: 'guardian-chat',
          model: 'gemini-nano',
          backend: 'google_ai',
          latencyMs: 5,
          fallbackUsed: false,
        };
      },
    }
  );

  assert.equal(captured[0].inferenceMode, 'only_on_device');
  assert.equal(typeof captured[0].firstChunkTimeoutMs, 'number');
  assert.ok((captured[0].firstChunkTimeoutMs ?? 99_999) <= 15_000);
});

test('computeAdaptiveOnDeviceTimeoutMs grants extra cold-start headroom when cloud auth is unavailable', () => {
  const signedInCold = computeAdaptiveOnDeviceTimeoutMs('focus-decision', {
    isWarm: false,
    tier: 'standard',
    cloudAuthAvailable: true,
  });
  const signedOutCold = computeAdaptiveOnDeviceTimeoutMs('focus-decision', {
    isWarm: false,
    tier: 'standard',
    cloudAuthAvailable: false,
  });
  assert.ok(signedOutCold >= 15_000);
  assert.ok(signedOutCold > signedInCold);

  const chatSignedOutCold = computeAdaptiveOnDeviceTimeoutMs('guardian-chat', {
    isWarm: false,
    tier: 'standard',
    cloudAuthAvailable: false,
  });
  assert.ok(chatSignedOutCold >= 18_000);
});

test('warmUpBaseSession yields while a live on-device request is active', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  clearOnDeviceSessionCache();
  let createCalls = 0;

  try {
    let releaseLiveChunk!: () => void;
    const liveChunkGate = new Promise<void>((resolve) => {
      releaseLiveChunk = resolve;
    });

    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async () => {
        createCalls++;
        return {
          inputQuota: 4096,
          inputUsage: 0,
          clone: async () => ({
            inputQuota: 4096,
            inputUsage: 0,
            destroy: () => {},
            promptStreaming: () => ({
              async *[Symbol.asyncIterator]() {
                await liveChunkGate;
                yield 'done';
              },
            }),
          }),
          destroy: () => {},
        };
      },
    };

    const livePromise = runOnDeviceLanguageModelStream({
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      systemInstruction: 'Live system prompt',
      acquireTimeoutMs: 500,
      firstChunkTimeoutMs: 500,
      totalTimeoutMs: 1_000,
    });

    await sleep(15);
    const warmedDuringLive = await warmUpBaseSession({
      outputLanguage: 'en',
      systemInstruction: 'Competing background prewarm prompt',
    });
    assert.equal(warmedDuringLive, false);
    assert.equal(createCalls, 1);

    releaseLiveChunk();
    const res = await livePromise;
    assert.equal(res.ok, true);
  } finally {
    clearOnDeviceSessionCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});

test('aiService attaches onDeviceStatus and skips cooldown on cold signed-out timeouts', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  aiService.clearModelCache();

  try {
    (globalThis as any).LanguageModel = {
      availability: async () => 'downloadable',
      create: async () => {
        throw new Error('Should not create while downloadable');
      },
    };

    await assert.rejects(
      () =>
        aiService.generate({
          role: 'focus-decision',
          prompt: 'Test prompt',
          inferenceMode: 'prefer_on_device',
        }),
      (err: any) =>
        err instanceof AIServiceError &&
        err.code === 'AUTH_REQUIRED' &&
        err.onDeviceStatus === 'downloadable'
    );
    assert.equal(aiService.isRoleCoolingDown('focus-decision'), false);

    // Cold timeout when signed out must not trip cooldown into a Nano blackout
    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async (_opts: any) => {
        await sleep(120);
        return {
          destroy: () => {},
          clone: async () => ({ destroy: () => {}, prompt: async () => '0' }),
        };
      },
    };

    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        () =>
          aiService.generate({
            role: 'focus-decision',
            prompt: 'Cold timeout test',
            inferenceMode: 'prefer_on_device',
            timeoutMs: 25,
          }),
        (err: any) => err instanceof AIServiceError && err.code === 'TIMEOUT'
      );
    }
    assert.equal(aiService.isRoleCoolingDown('focus-decision'), false);
  } finally {
    aiService.clearModelCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});

test('aiService.generateStream preserves cold signed-out timeout headroom instead of clamping focus-decision to 8s defaultTimeoutMs', async () => {
  const originalLM = (globalThis as any).LanguageModel;
  aiService.clearModelCache();

  try {
    (globalThis as any).LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        inputQuota: 4096,
        inputUsage: 0,
        destroy: () => {},
        clone: async () => ({
          inputQuota: 4096,
          inputUsage: 0,
          destroy: () => {},
          promptStreaming: () => ({
            async *[Symbol.asyncIterator]() {
              await sleep(20);
              yield '0';
            },
          }),
        }),
      }),
    };

    const res = await aiService.generateStream({
      role: 'focus-decision',
      prompt: 'Goal: study\nDomain: docs.python.org',
      inferenceMode: 'prefer_on_device',
    });

    assert.equal(res.source, 'on_device');
    assert.equal(res.text, '0');
  } finally {
    aiService.clearModelCache();
    (globalThis as any).LanguageModel = originalLM;
  }
});
