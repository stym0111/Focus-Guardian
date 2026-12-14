import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFocusDecision, normalizeGuardianUrl } from '../src/ai/focusDecision.ts';
import { STORAGE_KEYS } from '../src/constants.ts';
import type { AIGenerateResult } from '../src/ai/types.ts';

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
  evaluateTabForGuardian,
  handleActiveFocusChangeForGuardian,
  resetGuardianRuntimeStateForTests,
} = await import('../src/background/focusGuardian.ts');

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setupMockChrome(options: {
  sessionId?: string;
  goal?: string;
  tabUrl?: string;
  tabTitle?: string;
  tabStatus?: 'loading' | 'complete';
}) {
  const originalChrome = (globalThis as any).chrome;
  const now = Date.now();
  const sessionId = options.sessionId ?? 'gs_stab_1';
  const goal = options.goal ?? 'study physics';
  let currentTabUrl = options.tabUrl ?? 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const tabTitle = options.tabTitle ?? 'Gaming Video';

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
  let contextRequests = 0;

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
        url: currentTabUrl,
        title: tabTitle,
        status: options.tabStatus ?? 'complete',
        active: true,
        discarded: false,
        windowId: 1,
      }),
      query: async () => [
        {
          id: 101,
          url: currentTabUrl,
          title: tabTitle,
          active: true,
          windowId: 1,
        },
      ],
      sendMessage: (tabId: number, payload: any, cb?: (res?: any) => void) => {
        if (payload?.type === 'GUARDIAN_REQUEST_CONTEXT' || payload?.type === 'GUARDIAN_REQUEST_DETAILS') {
          contextRequests += 1;
          cb?.({
            url: currentTabUrl,
            domain: 'youtube.com',
            title: tabTitle,
            headings: '',
            snippet: '',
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
      executeScript: async () => [],
    },
    alarms: {
      create: () => {},
      clear: async () => true,
      getAll: async () => [],
    },
    notifications: {
      create: () => {},
    },
  };

  return {
    sentTabMessages,
    localStore,
    setTabUrl: (url: string) => {
      currentTabUrl = url;
    },
    getContextRequests: () => contextRequests,
    cleanup: () => {
      resetGuardianRuntimeStateForTests();
      (globalThis as any).chrome = originalChrome;
    },
  };
}

test('normalizeGuardianUrl preserves exact full URLs so distinct query params/hashes never collide', () => {
  const urlA = 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const urlB = 'https://www.youtube.com/watch?v=2y1nyNnW89I';
  assert.notEqual(normalizeGuardianUrl(urlA, 'youtube.com'), normalizeGuardianUrl(urlB, 'youtube.com'));
  assert.equal(normalizeGuardianUrl(urlA, 'youtube.com'), urlA);
  assert.equal(normalizeGuardianUrl(urlB, 'youtube.com'), urlB);

  const urlWithExtraParam = 'https://www.youtube.com/watch?v=ydLjigyxpvU&t=120s';
  assert.notEqual(
    normalizeGuardianUrl(urlA, 'youtube.com'),
    normalizeGuardianUrl(urlWithExtraParam, 'youtube.com')
  );
  assert.equal(normalizeGuardianUrl(urlWithExtraParam, 'youtube.com'), urlWithExtraParam);

  const hashA = 'https://example.com/docs#section-1';
  const hashB = 'https://example.com/docs#section-2';
  assert.notEqual(normalizeGuardianUrl(hashA), normalizeGuardianUrl(hashB));
});

test('AI verdict cache scopes strictly to exact URL (ydLjigyxpvU vs 2y1nyNnW89I)', async () => {
  const urlA = 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const urlB = 'https://www.youtube.com/watch?v=2y1nyNnW89I';
  const mock = setupMockChrome({ tabUrl: urlA, tabTitle: 'Watch Video' });
  const evaluatedUrls: string[] = [];

  try {
    const generateFn = async (req: any): Promise<AIGenerateResult> => {
      evaluatedUrls.push(req.prompt);
      const isA = String(req.prompt).includes('ydLjigyxpvU');
      return {
        text: isA ? '2|Gaming video unrelated to physics' : '0',
        source: 'in_cloud',
        role: 'focus-decision',
        model: 'gemini-3.5-flash-lite',
        backend: 'google_ai',
        latencyMs: 5,
        fallbackUsed: false,
      };
    };

    // 1. Evaluate urlA -> BLOCK (2) and cache under exact urlA
    await evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'Watch Video' },
      false,
      { generateFn }
    );
    assert.equal(evaluatedUrls.length, 1);

    // 2. Re-evaluate exact same urlA -> cache hit (no new AI call)
    await evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'Watch Video' },
      false,
      { generateFn }
    );
    assert.equal(evaluatedUrls.length, 1);

    // 3. Navigate to urlB -> MUST NOT reuse urlA's cached BLOCK verdict
    mock.setTabUrl(urlB);
    await evaluateTabForGuardian(
      101,
      { url: urlB, domain: 'youtube.com', title: 'Watch Video' },
      false,
      { generateFn }
    );
    assert.equal(evaluatedUrls.length, 2);

    const lastMsg = mock.sentTabMessages[mock.sentTabMessages.length - 1];
    assert.equal(lastMsg?.payload?.type, 'GUARDIAN_CLEAR_BLOCK');
  } finally {
    mock.cleanup();
  }
});

test('evaluateFocusDecision preserves committed BLOCK (2) verdict if stream fails mid-reason', async () => {
  let detectedCount = 0;

  const res = await evaluateFocusDecision(
    {
      goal: 'study physics',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
      title: 'Gaming Highlight Reel',
    },
    {
      inferenceMode: 'prefer_in_cloud',
      streamCallbacks: {
        onVerdictDetected: () => {
          detectedCount += 1;
        },
      },
      generateStreamFn: async (_req, cbs) => {
        cbs?.onChunk?.('2|Gaming reel ', '2|Gaming reel ');
        cbs?.onChunk?.('distracts from physics', '2|Gaming reel distracts from physics');
        throw new Error('Stream connection dropped mid-sentence');
      },
    }
  );

  assert.equal(detectedCount, 1);
  assert.equal(res.verdict, 2);
  assert.equal(res.valid, true);
  assert.equal(res.fallbackSafety, false);
  assert.equal(res.reason, 'Gaming reel distracts from physics');
});

test('transient failure on re-evaluation of an already-blocked URL does not clear active blockscreen', async () => {
  const urlA = 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const mock = setupMockChrome({ tabUrl: urlA, tabTitle: 'YouTube' });

  try {
    // Initial evaluation blocks urlA
    await evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'YouTube' },
      true,
      {
        generateFn: async (): Promise<AIGenerateResult> => ({
          text: '2|Distracting video unrelated to studying physics',
          source: 'in_cloud',
          role: 'focus-decision',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 5,
          fallbackUsed: false,
        }),
      }
    );

    assert.equal(
      mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK'),
      true
    );

    const msgCountBeforeReeval = mock.sentTabMessages.length;

    // Subsequent re-evaluation (e.g. title update) fails transiently
    await evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'Gaming Stream - YouTube' },
      false,
      {
        retryDelayMs: 5000,
        generateFn: async (): Promise<AIGenerateResult> => {
          throw new Error('Transient timeout');
        },
      }
    );

    const newMessages = mock.sentTabMessages.slice(msgCountBeforeReeval);
    assert.equal(
      newMessages.some((m) => m.payload?.type === 'GUARDIAN_CLEAR_BLOCK'),
      false
    );
  } finally {
    mock.cleanup();
  }
});

test('overlapping evaluation aborts prior in-flight evaluation without clearing block', async () => {
  const urlA = 'https://www.youtube.com/watch?v=ydLjigyxpvU';
  const mock = setupMockChrome({ tabUrl: urlA, tabTitle: 'YouTube' });

  let firstSignalAborted = false;

  try {
    const firstEval = evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'YouTube' },
      true,
      {
        generateFn: async (req): Promise<AIGenerateResult> => {
          await new Promise<void>((resolve) => {
            req.signal?.addEventListener(
              'abort',
              () => {
                firstSignalAborted = true;
                resolve();
              },
              { once: true }
            );
          });
          throw new Error('Aborted');
        },
      }
    );

    // Allow first evaluation to reach generateFn
    await sleep(15);

    // Second evaluation arrives with updated title for the same tab
    const secondEval = evaluateTabForGuardian(
      101,
      { url: urlA, domain: 'youtube.com', title: 'Gaming Stream - YouTube' },
      false,
      {
        generateFn: async (): Promise<AIGenerateResult> => ({
          text: '2|Gaming stream is off-topic',
          source: 'in_cloud',
          role: 'focus-decision',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 5,
          fallbackUsed: false,
        }),
      }
    );

    await Promise.all([firstEval, secondEval]);

    assert.equal(firstSignalAborted, true);
    assert.equal(
      mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_CLEAR_BLOCK'),
      false
    );
    assert.equal(
      mock.sentTabMessages.some((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK'),
      true
    );
  } finally {
    mock.cleanup();
  }
});

test('handleActiveFocusChangeForGuardian coalesces rapid duplicate focus events for the same tab', async () => {
  const mock = setupMockChrome({
    tabUrl: 'https://www.youtube.com/watch?v=ydLjigyxpvU',
    tabTitle: 'Video',
  });

  try {
    await Promise.all([
      handleActiveFocusChangeForGuardian(101, false),
      handleActiveFocusChangeForGuardian(101, false),
      handleActiveFocusChangeForGuardian(101, false),
    ]);

    await sleep(180);
    assert.equal(mock.getContextRequests(), 1);
  } finally {
    mock.cleanup();
  }
});
