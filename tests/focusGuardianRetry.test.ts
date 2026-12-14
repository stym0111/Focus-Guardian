import test from 'node:test';
import assert from 'node:assert/strict';
import * as focusDecisionModule from '../src/ai/focusDecision.ts';
import { SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../src/constants.ts';
import { AIServiceError, type AIGenerateResult } from '../src/ai/types.ts';

// Provide minimal IndexedDB stubs so importing modules that transitively load dbService works in Node
for (const ctor of [
  'IDBRequest',
  'IDBTransaction',
  'IDBDatabase',
  'IDBObjectStore',
  'IDBIndex',
  'IDBCursor',
]) {
  if (typeof (globalThis as any)[ctor] === 'undefined') {
    (globalThis as any)[ctor] = class {};
  }
}
if (typeof (globalThis as any).indexedDB === 'undefined') {
  const FakeIDBRequest = (globalThis as any).IDBRequest;
  (globalThis as any).indexedDB = {
    open: () => {
      const req = new FakeIDBRequest();
      req.addEventListener = () => {};
      req.removeEventListener = () => {};
      return req;
    },
  };
}

const {
  AI1_MAX_RETRIES_PER_EVAL,
  evaluateTabForGuardian,
  handleTabNavigatedForGuardian,
  resetGuardianRuntimeStateForTests,
} = await import('../src/background/focusGuardian.ts');

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface MockChromeHandles {
  sentTabMessages: Array<{ tabId: number; payload: any }>;
  createdNotifications: Array<{ id: string; options: any }>;
  createdAlarms: Array<{ name: string; info: any }>;
  localStore: Record<string, any>;
  sessionStore: Record<string, any>;
  cleanup: () => void;
}

function setupMockChrome(options: {
  sessionId?: string;
  goal?: string;
  tabUrl?: string;
  tabTitle?: string;
  scriptingReject?: boolean;
}): MockChromeHandles {
  const originalChrome = (globalThis as any).chrome;
  const now = Date.now();
  const sessionId = options.sessionId ?? 'gs_test_1';
  const goal = options.goal ?? 'watch physics lecture on yt';
  const tabUrl = options.tabUrl ?? 'https://www.youtube.com/';
  const tabTitle = options.tabTitle ?? 'YouTube';

  const localStore: Record<string, any> = {
    [STORAGE_KEYS.GUARDIAN_SESSION]: {
      id: sessionId,
      goal,
      startedAt: now - 60_000,
      endsAt: now + 30 * 60_000,
      durationMinutes: 30,
      strictMode: false,
      isActive: true,
      breakUntil: null,
    },
    [STORAGE_KEYS.GUARDIAN_VERDICTS]: { [sessionId]: {} },
    [STORAGE_KEYS.SETTINGS]: {
      aiInferenceMode: 'prefer_in_cloud',
      notifications: true,
    },
  };
  const sessionStore: Record<string, any> = {};
  const sentTabMessages: Array<{ tabId: number; payload: any }> = [];
  const createdNotifications: Array<{ id: string; options: any }> = [];
  const createdAlarms: Array<{ name: string; info: any }> = [];

  (globalThis as any).chrome = {
    runtime: { lastError: null },
    storage: {
      local: {
        get: async (keys: string[]) => {
          const out: Record<string, any> = {};
          for (const k of keys) out[k] = localStore[k];
          return out;
        },
        set: async (patch: Record<string, any>) => {
          Object.assign(localStore, patch);
        },
      },
      session: {
        get: async (keys: string[]) => {
          const out: Record<string, any> = {};
          for (const k of keys) out[k] = sessionStore[k];
          return out;
        },
        set: async (patch: Record<string, any>) => {
          Object.assign(sessionStore, patch);
        },
        remove: async (keys: string[]) => {
          for (const k of keys) delete sessionStore[k];
        },
      },
    },
    tabs: {
      get: async (tabId: number) => ({
        id: tabId,
        url: tabUrl,
        title: tabTitle,
        active: true,
        discarded: false,
        windowId: 1,
      }),
      query: async () => [
        {
          id: 101,
          url: tabUrl,
          title: tabTitle,
          active: true,
          windowId: 1,
        },
      ],
      sendMessage: (tabId: number, payload: any, cb?: (res?: any) => void) => {
        if (payload?.type === 'GUARDIAN_REQUEST_CONTEXT' || payload?.type === 'GUARDIAN_REQUEST_DETAILS') {
          cb?.({
            url: tabUrl,
            domain: 'youtube.com',
            title: tabTitle,
            headings: 'Home',
            snippet: 'Watch videos',
          });
          return;
        }
        sentTabMessages.push({ tabId, payload });
        cb?.();
      },
    },
    windows: {
      get: async () => ({ id: 1, focused: true, state: 'normal' }),
    },
    scripting: {
      executeScript: async () => {
        if (options.scriptingReject) {
          throw new Error('Cannot inject');
        }
        return [];
      },
    },
    alarms: {
      create: (name: string, info: any) => {
        createdAlarms.push({ name, info });
      },
      clear: async () => true,
      getAll: async () => [],
    },
    notifications: {
      create: (id: string, notifOptions: any) => {
        createdNotifications.push({ id, options: notifOptions });
      },
    },
  };

  return {
    sentTabMessages,
    createdNotifications,
    createdAlarms,
    localStore,
    sessionStore,
    cleanup: () => {
      resetGuardianRuntimeStateForTests();
      (globalThis as any).chrome = originalChrome;
    },
  };
}

test('focusDecision does not export evaluateObviousDistractionFallback and AI1 WAIT/ALLOW on YouTube home feed is respected', async () => {
  assert.equal('evaluateObviousDistractionFallback' in focusDecisionModule, false);

  const mock = setupMockChrome({
    goal: 'watch physics lecture on yt',
    tabUrl: 'https://www.youtube.com/',
    tabTitle: 'YouTube',
  });

  try {
    await evaluateTabForGuardian(
      101,
      { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
      true,
      {
        generateFn: async (): Promise<AIGenerateResult> => ({
          text: '1',
          source: 'in_cloud',
          role: 'focus-decision',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 12,
          fallbackUsed: false,
        }),
      }
    );

    const blockMsgs = mock.sentTabMessages.filter((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK');
    const clearMsgs = mock.sentTabMessages.filter((m) => m.payload?.type === 'GUARDIAN_CLEAR_BLOCK');
    assert.equal(blockMsgs.length, 0);
    assert.ok(clearMsgs.length >= 1);
    assert.equal(
      mock.createdAlarms.some((a) => a.name === 'guardian-recheck::101'),
      true
    );
  } finally {
    mock.cleanup();
  }
});

test('retries AI1 after a short delay when AI1 fails transiently and recovers without outage notice', async () => {
  const mock = setupMockChrome({
    goal: 'watch physics lecture on yt',
    tabUrl: 'https://www.youtube.com/watch?v=abc123',
    tabTitle: 'Gaming Stream',
  });

  let callCount = 0;

  try {
    await evaluateTabForGuardian(
      101,
      {
        url: 'https://www.youtube.com/watch?v=abc123',
        domain: 'youtube.com',
        title: 'Gaming Stream',
      },
      true,
      {
        retryDelayMs: 25,
        generateFn: async (): Promise<AIGenerateResult> => {
          callCount += 1;
          if (callCount === 1) {
            throw new Error('Transient network error');
          }
          return {
            text: '2|Gaming stream is unrelated to physics lecture',
            source: 'in_cloud',
            role: 'focus-decision',
            model: 'gemini-3.5-flash-lite',
            backend: 'google_ai',
            latencyMs: 10,
            fallbackUsed: false,
          };
        },
      }
    );

    // Initially failed open so session continues without blocking
    assert.equal(callCount, 1);
    assert.equal(mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK'), false);
    assert.equal(mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_CLEAR_BLOCK'), true);

    await sleep(60);

    // Retry fired and applied AI1 verdict
    assert.equal(callCount, 2);
    const blockMsg = mock.sentTabMessages.find((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK');
    assert.ok(blockMsg);
    assert.equal(blockMsg.payload.reason, 'Gaming stream is unrelated to physics lecture');
    assert.equal(
      mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_AI1_UNAVAILABLE_NOTICE'),
      false
    );
    assert.equal(mock.createdNotifications.length, 0);
  } finally {
    mock.cleanup();
  }
});

test('informs user once without annoying when AI1 fails continuously and keeps focus session active', async () => {
  const mock = setupMockChrome({
    sessionId: 'gs_outage_1',
    goal: 'watch physics lecture on yt',
    tabUrl: 'https://www.youtube.com/',
    tabTitle: 'YouTube',
  });

  let callCount = 0;

  try {
    const alwaysFailFn = async (): Promise<AIGenerateResult> => {
      callCount += 1;
      throw new Error('Cloud AI unreachable');
    };

    await evaluateTabForGuardian(
      101,
      { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
      true,
      { retryDelayMs: 15, generateFn: alwaysFailFn }
    );

    await sleep(90);

    // 1 initial attempt + 2 retries = 3 total attempts
    assert.equal(callCount, 1 + AI1_MAX_RETRIES_PER_EVAL);

    const outageToasts = mock.sentTabMessages.filter(
      (m) => m.payload?.type === 'GUARDIAN_AI1_UNAVAILABLE_NOTICE'
    );
    assert.equal(outageToasts.length, 1);
    assert.match(outageToasts[0].payload.message, /focus session will continue/i);
    assert.equal(mock.localStore[STORAGE_KEYS.GUARDIAN_SESSION].isActive, true);
    assert.equal(mock.sessionStore[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]?.status, 'fail_open');

    // Subsequent failure on another tab in the same session should NOT re-notify the user
    await evaluateTabForGuardian(
      102,
      { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
      true,
      { retryDelayMs: 15, generateFn: alwaysFailFn }
    );
    await sleep(40);

    const outageToastsAfterSecondTab = mock.sentTabMessages.filter(
      (m) => m.payload?.type === 'GUARDIAN_AI1_UNAVAILABLE_NOTICE'
    );
    assert.equal(outageToastsAfterSecondTab.length, 1);
    assert.equal(mock.createdNotifications.length, 0);
  } finally {
    mock.cleanup();
  }
});

test('cancels pending AI1 retry if tab navigates away before retry fires', async () => {
  const mock = setupMockChrome({
    goal: 'watch physics lecture on yt',
    tabUrl: 'https://www.youtube.com/',
    tabTitle: 'YouTube',
  });

  let callCount = 0;

  try {
    await evaluateTabForGuardian(
      101,
      { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
      true,
      {
        retryDelayMs: 30,
        generateFn: async (): Promise<AIGenerateResult> => {
          callCount += 1;
          throw new Error('Temporary failure');
        },
      }
    );

    assert.equal(callCount, 1);
    handleTabNavigatedForGuardian(101, 'https://arxiv.org/');
    await sleep(60);

    // Cancelled retry should never have run
    assert.equal(callCount, 1);
  } finally {
    mock.cleanup();
  }
});

test('coalesces overlapping evaluations for the same URL and preserves confirmed block on transient re-eval error', async () => {
  const mock = setupMockChrome({
    goal: 'watch physics lecture on yt',
    tabUrl: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
    tabTitle: 'YouTube',
  });

  let callCount = 0;
  let releaseFirstCall!: () => void;

  try {
    const firstEvalPromise = evaluateTabForGuardian(
      101,
      {
        url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
        domain: 'youtube.com',
        title: 'YouTube',
      },
      false,
      {
        generateFn: async (): Promise<AIGenerateResult> => {
          callCount += 1;
          await new Promise<void>((resolve) => {
            releaseFirstCall = resolve;
          });
          return {
            text: '2|Unrelated entertainment video',
            source: 'in_cloud',
            role: 'focus-decision',
            model: 'gemini-3.5-flash-lite',
            backend: 'google_ai',
            latencyMs: 10,
            fallbackUsed: false,
          };
        },
      }
    );

    // Wait a microtask for first call to enter generateFn
    await sleep(10);
    assert.equal(callCount, 1);

    // Duplicate trigger with identical context should be ignored
    await evaluateTabForGuardian(
      101,
      {
        url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
        domain: 'youtube.com',
        title: 'YouTube',
      },
      false,
      {
        generateFn: async (): Promise<AIGenerateResult> => {
          callCount += 1;
          return {
            text: '0',
            source: 'in_cloud',
            role: 'focus-decision',
            model: 'gemini-3.5-flash-lite',
            backend: 'google_ai',
            latencyMs: 5,
            fallbackUsed: false,
          };
        },
      }
    );
    assert.equal(callCount, 1);

    // Updated title arrives while first call is still running -> queued as follow-up, not racing in parallel
    let followUpRan = false;
    await evaluateTabForGuardian(
      101,
      {
        url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
        domain: 'youtube.com',
        title: 'Funny Cat Compilation - YouTube',
      },
      false,
      {
        retryDelayMs: 5000,
        generateFn: async (): Promise<AIGenerateResult> => {
          callCount += 1;
          followUpRan = true;
          throw new Error('Transient re-eval failure');
        },
      }
    );
    assert.equal(callCount, 1);

    releaseFirstCall();
    await firstEvalPromise;
    await sleep(25);

    assert.equal(followUpRan, true);
    assert.equal(callCount, 2);

    // First call showed block; transient failure on follow-up must NOT clear the block or trip fail_open
    const blockMsgs = mock.sentTabMessages.filter((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK');
    const clearMsgs = mock.sentTabMessages.filter((m) => m.payload?.type === 'GUARDIAN_CLEAR_BLOCK');
    assert.equal(blockMsgs.length, 1);
    assert.equal(clearMsgs.length, 0);
    assert.notEqual(mock.sessionStore[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]?.status, 'fail_open');
  } finally {
    mock.cleanup();
  }
});

test('aborts stale evaluation when navigating to a distinct video URL and caches each URL independently', async () => {
  const urlA = 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const urlB = 'https://www.youtube.com/watch?v=2y1nyNnW89I';
  let currentTabUrl = urlA;

  const mock = setupMockChrome({
    goal: 'watch physics lecture on yt',
    tabUrl: urlA,
    tabTitle: 'Video A',
  });
  // Override tabs.get so URL reflects currentTabUrl
  (globalThis as any).chrome.tabs.get = async (tabId: number) => ({
    id: tabId,
    url: currentTabUrl,
    title: currentTabUrl === urlA ? 'Video A' : 'Physics Lecture B',
    active: true,
    discarded: false,
    windowId: 1,
  });

  let releaseUrlACall!: () => void;
  let urlAAborted = false;

  try {
    const evalA = evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'Video A' },
      false,
      {
        generateFn: async (req): Promise<AIGenerateResult> => {
          req.signal?.addEventListener('abort', () => {
            urlAAborted = true;
          });
          await new Promise<void>((resolve) => {
            releaseUrlACall = resolve;
          });
          return {
            text: '2|Entertainment video',
            source: 'in_cloud',
            role: 'focus-decision',
            model: 'gemini-3.5-flash-lite',
            backend: 'google_ai',
            latencyMs: 10,
            fallbackUsed: false,
          };
        },
      }
    );

    await sleep(10);
    currentTabUrl = urlB;
    await evaluateTabForGuardian(
      101,
      { url: urlB, domain: 'youtube.com', title: 'Physics Lecture B' },
      false,
      {
        generateFn: async (): Promise<AIGenerateResult> => ({
          text: '0',
          source: 'in_cloud',
          role: 'focus-decision',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 8,
          fallbackUsed: false,
        }),
      }
    );

    assert.equal(urlAAborted, true);
    releaseUrlACall();
    await evalA;

    const verdicts = mock.localStore[STORAGE_KEYS.GUARDIAN_VERDICTS]['gs_test_1'];
    assert.equal(verdicts['youtube.com/watch?v=2y1nyNnW89I']?.verdict, 0);
    assert.equal(verdicts['youtube.com/watch?v=ydLjigyxpvU'], undefined);
  } finally {
    mock.cleanup();
  }
});

test('evaluateFocusDecision gives non-zero-thinking cloud models headroom and preserves streamed BLOCK on mid-stream stall', async () => {
  let capturedMaxTokens: number | undefined;
  let capturedThinkingConfig: unknown;

  const nonZeroThinkingRes = await focusDecisionModule.evaluateFocusDecision(
    {
      goal: 'study algorithms',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
      title: 'Gaming Stream',
    },
    {
      inferenceMode: 'prefer_in_cloud',
      cloudModel: 'gemini-4-hydrogen',
      generateFn: async (req): Promise<AIGenerateResult> => {
        capturedMaxTokens = req.generationConfig?.maxOutputTokens;
        capturedThinkingConfig = req.generationConfig?.thinkingConfig;
        return {
          text: '2|Gaming stream distracts from algorithms',
          source: 'in_cloud',
          role: 'focus-decision',
          model: 'gemini-4-hydrogen',
          backend: 'google_ai',
          latencyMs: 15,
          fallbackUsed: false,
        };
      },
    }
  );

  assert.equal(nonZeroThinkingRes.verdict, 2);
  assert.ok((capturedMaxTokens ?? 0) >= 512);
  assert.equal(capturedThinkingConfig, undefined);

  let detectedVerdictCalls = 0;
  const midStreamStallRes = await focusDecisionModule.evaluateFocusDecision(
    {
      goal: 'study algorithms',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
      title: 'Gaming Stream',
    },
    {
      inferenceMode: 'prefer_in_cloud',
      cloudModel: 'gemini-3.5-flash-lite',
      streamCallbacks: {
        onVerdictDetected: () => {
          detectedVerdictCalls += 1;
        },
      },
      generateStreamFn: async (_req, cbs) => {
        cbs?.onChunk?.('2|Gaming ', '2|Gaming ');
        throw new Error('Stream timed out after emitting verdict');
      },
    }
  );

  assert.equal(detectedVerdictCalls, 1);
  assert.equal(midStreamStallRes.verdict, 2);
  assert.equal(midStreamStallRes.valid, true);
  assert.equal(midStreamStallRes.fallbackSafety, false);
  assert.equal(midStreamStallRes.reason, 'Gaming ');
});

test('does not trigger alarming AI1 Unavailable outage notice when local AI is downloadable or downloading', async () => {
  const mock = setupMockChrome({
    sessionId: 'gs_fresh_install_1',
    goal: 'study algorithms',
    tabUrl: 'https://www.youtube.com/',
    tabTitle: 'YouTube',
  });

  try {
    const freshInstallFailFn = async (): Promise<AIGenerateResult> => {
      throw new AIServiceError('AUTH_REQUIRED', 'Sign in with Google to use Cloud Gemini AI.', {
        role: 'focus-decision',
        onDeviceStatus: 'downloadable',
      });
    };

    for (let i = 0; i < 4; i++) {
      await evaluateTabForGuardian(
        101 + i,
        { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
        true,
        { retryDelayMs: 15, generateFn: freshInstallFailFn }
      );
    }

    await sleep(40);

    const outageToasts = mock.sentTabMessages.filter(
      (m) => m.payload?.type === 'GUARDIAN_AI1_UNAVAILABLE_NOTICE'
    );
    assert.equal(outageToasts.length, 0);
    assert.equal(mock.createdNotifications.length, 0);
    assert.equal(mock.sessionStore[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]?.status, 'fallback');
    assert.equal(
      mock.sessionStore[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]?.onDeviceStatus,
      'downloadable'
    );
  } finally {
    mock.cleanup();
  }
});
