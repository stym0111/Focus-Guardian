import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLocalFastPath,
  parseDecisionVerdict,
  parseStreamingVerdictPrefix,
} from '../src/ai/focusDecision.ts';
import {
  CLASSIFIER_STAGE1_SYSTEM_PROMPT,
  CLASSIFIER_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
} from '../src/ai/prompts.ts';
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
  recheckTabForGuardian,
  resetGuardianRuntimeStateForTests,
} = await import('../src/background/focusGuardian.ts');

function setupMockChrome(options: {
  sessionId?: string;
  goal?: string;
  tabUrl?: string;
  tabTitle?: string;
  tabActive?: boolean;
  windowFocused?: boolean;
  detailsHeadings?: string;
  detailsSnippet?: string;
}) {
  const originalChrome = (globalThis as any).chrome;
  const now = Date.now();
  const sessionId = options.sessionId ?? 'gs_fixes_1';
  const goal = options.goal ?? 'study algorithms';
  const tabUrl = options.tabUrl ?? 'https://www.youtube.com/';
  const tabTitle = options.tabTitle ?? 'YouTube';
  let tabActive = options.tabActive ?? true;
  let windowFocused = options.windowFocused ?? true;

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
  const createdAlarms: Array<{ name: string; info: any }> = [];
  let detailsRequests = 0;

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
        active: tabActive,
        discarded: false,
        windowId: 1,
      }),
      query: async () => [
        {
          id: 101,
          url: tabUrl,
          title: tabTitle,
          active: tabActive,
          windowId: 1,
        },
      ],
      sendMessage: (tabId: number, payload: any, cb?: (res?: any) => void) => {
        if (payload?.type === 'GUARDIAN_REQUEST_DETAILS' || payload?.type === 'GUARDIAN_REQUEST_CONTEXT') {
          detailsRequests += 1;
          cb?.({
            url: tabUrl,
            domain: 'youtube.com',
            title: tabTitle,
            headings: options.detailsHeadings ?? 'Trending Shorts | Gaming Livestreams',
            snippet: options.detailsSnippet ?? 'Watch funny gaming clips and viral shorts',
          });
          return;
        }
        sentTabMessages.push({ tabId, payload });
        cb?.();
      },
    },
    windows: {
      get: async () => ({ id: 1, focused: windowFocused, state: 'normal' }),
    },
    scripting: {
      executeScript: async () => [],
    },
    alarms: {
      create: (name: string, info: any) => {
        createdAlarms.push({ name, info });
      },
      clear: async () => true,
      getAll: async () => [],
    },
    notifications: {
      create: () => {},
    },
  };

  return {
    sentTabMessages,
    createdAlarms,
    getDetailsRequests: () => detailsRequests,
    setTabFocused: (active: boolean, focused: boolean) => {
      tabActive = active;
      windowFocused = focused;
    },
    cleanup: () => {
      resetGuardianRuntimeStateForTests();
      (globalThis as any).chrome = originalChrome;
    },
  };
}

test('evaluateLocalFastPath does not treat google.dev as blank search and blocks subdomain keyword loopholes', () => {
  assert.equal(
    evaluateLocalFastPath({
      goal: 'study algorithms',
      url: 'https://google.dev/',
      domain: 'google.dev',
    }),
    null
  );

  assert.equal(
    evaluateLocalFastPath({
      goal: 'study algorithms',
      url: 'https://www.google.co.in/',
      domain: 'google.co.in',
    })?.verdict,
    0
  );

  // Subdomain prefix "sub" or "m" must not bypass hard distraction categories for goals like "submit" or "math"
  assert.equal(
    evaluateLocalFastPath({
      goal: 'submit math assignment',
      url: 'https://sub.badsite.com/',
      domain: 'sub.badsite.com',
      categoryIndex: 10,
    })?.verdict,
    2
  );

  assert.equal(
    evaluateLocalFastPath({
      goal: 'math homework',
      url: 'https://m.dating.com/',
      domain: 'm.dating.com',
      categoryIndex: 12,
    })?.verdict,
    2
  );

  // Explicit mention of registrable domain label still allows override
  assert.equal(
    evaluateLocalFastPath({
      goal: 'research badsite moderation',
      url: 'https://sub.badsite.com/',
      domain: 'sub.badsite.com',
      categoryIndex: 10,
    }),
    null
  );
});

test('parseDecisionVerdict keeps leading BLOCK verdict when reason mentions MORE_INFO and extracts labeled reason', () => {
  const blockedWithKeyword = parseDecisionVerdict('2|NEED_MORE_INFO is not needed, clearly gaming', true);
  assert.equal(blockedWithKeyword.verdict, 2);
  assert.equal(blockedWithKeyword.needsMoreInfo, false);
  assert.equal(blockedWithKeyword.reason, 'NEED_MORE_INFO is not needed, clearly gaming');

  const labeledBlock = parseDecisionVerdict('Decision: 2|Gaming stream off-topic', false);
  assert.equal(labeledBlock.verdict, 2);
  assert.equal(labeledBlock.valid, true);
  assert.equal(labeledBlock.reason, 'Gaming stream off-topic');

  const echoedPlaceholder = parseDecisionVerdict(
    "2|<6-12 word witty quip> You're aiming for deep research, not a quick placement!",
    false
  );
  assert.equal(echoedPlaceholder.verdict, 2);
  assert.equal(
    echoedPlaceholder.reason,
    "You're aiming for deep research, not a quick placement!"
  );

  const wrappedInAngles = parseDecisionVerdict(
    "2|<Oops! Looks like someone's diverting from deep dives.>",
    false
  );
  assert.equal(wrappedInAngles.verdict, 2);
  assert.equal(wrappedInAngles.reason, "Oops! Looks like someone's diverting from deep dives.");

  assert.equal(parseStreamingVerdictPrefix('2|<6-12 word witty')?.partialReason, '');
  assert.equal(
    parseStreamingVerdictPrefix("2|<6-12 word witty quip> You're aiming")?.partialReason,
    "You're aiming"
  );
  assert.equal(
    parseStreamingVerdictPrefix("2|<Oops! Looks like someone's>")?.partialReason,
    "Oops! Looks like someone's"
  );
  assert.equal(
    parseDecisionVerdict('2|React > TikTok when shipping your app', false).reason,
    'React > TikTok when shipping your app'
  );
});

test('classifier prompts avoid angle-bracket placeholder syntax', () => {
  assert.equal(/[<>]/.test(CLASSIFIER_SYSTEM_PROMPT), false);
  assert.equal(/[<>]/.test(CLASSIFIER_STAGE1_SYSTEM_PROMPT), false);
  const samplePrompt = buildClassifierUserPrompt(
    { goal: 'deep research', domain: 'youtube.com', url: 'https://youtube.com', title: 'Vlog' },
    false
  );
  assert.equal(/[<>]/.test(samplePrompt), false);
});

test('buildClassifierUserPrompt forbids repeating 1 during Wait & Watch recheck', () => {
  const prompt = buildClassifierUserPrompt(
    {
      goal: 'study algorithms',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/',
      title: 'YouTube',
      isWaitRecheck: true,
    },
    false
  );
  assert.match(prompt, /2-minute Wait & Watch window/);
  assert.match(prompt, /do not reply "1"/);
});

test('Wait & Watch recheck does not loop infinitely if AI still returns 1, and carries pending recheck when returning to tab', async () => {
  const mock = setupMockChrome({
    tabUrl: 'https://www.youtube.com/',
    tabTitle: 'YouTube',
    tabActive: false,
    windowFocused: true,
  });

  try {
    // 1. Alarm fires while tab is inactive -> skips immediate evaluation and marks pending recheck
    await recheckTabForGuardian(101, { isWaitRecheck: true, requireActive: true });
    assert.equal(mock.getDetailsRequests(), 0);

    // 2. User switches back to tab -> evaluateTabForGuardian inherits pending isWaitRecheck and fetches full details
    mock.setTabFocused(true, true);
    let capturedPrompt = '';
    await evaluateTabForGuardian(
      101,
      { url: 'https://www.youtube.com/', domain: 'youtube.com', title: 'YouTube' },
      false,
      {
        generateFn: async (req): Promise<AIGenerateResult> => {
          capturedPrompt = req.prompt;
          return {
            text: '1',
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

    assert.equal(mock.getDetailsRequests(), 1);
    assert.match(capturedPrompt, /do not reply "1"/);
    // Must not schedule another 2-minute Wait & Watch alarm after a Wait & Watch recheck
    assert.equal(
      mock.createdAlarms.some((a) => a.name === 'guardian-recheck::101'),
      false
    );
  } finally {
    mock.cleanup();
  }
});

test('generic h1 without snippet still triggers Stage 1 NEED_MORE_INFO -> Stage 2 details fetch', async () => {
  const mock = setupMockChrome({
    tabUrl: 'https://example.com/',
    tabTitle: 'Example',
    detailsHeadings: 'Gaming Livestreams',
    detailsSnippet: 'Watch top gaming creators live right now',
  });

  let callNum = 0;
  try {
    await evaluateTabForGuardian(
      101,
      {
        url: 'https://example.com/',
        domain: 'example.com',
        title: 'Example',
        headings: 'Home',
        snippet: '',
      },
      true,
      {
        generateFn: async (req): Promise<AIGenerateResult> => {
          callNum += 1;
          if (callNum === 1) {
            assert.match(req.prompt, /"3"/);
            return {
              text: '3',
              source: 'in_cloud',
              role: 'focus-decision',
              model: 'gemini-3.5-flash-lite',
              backend: 'google_ai',
              latencyMs: 5,
              fallbackUsed: false,
            };
          }
          assert.match(req.prompt, /Watch top gaming creators/);
          return {
            text: '2|Gaming livestreams pull focus from algorithms',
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

    assert.equal(callNum, 2);
    assert.equal(mock.getDetailsRequests(), 1);
    const blockMsg = mock.sentTabMessages.find((m) => m.payload?.type === 'GUARDIAN_SHOW_BLOCK');
    assert.ok(blockMsg);
    assert.equal(blockMsg.payload.reason, 'Gaming livestreams pull focus from algorithms');
  } finally {
    mock.cleanup();
  }
});
