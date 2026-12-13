import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGuardianContextBlock,
  buildGuardianSystemPrompt,
  createLiveSnapshotFromEnv,
  detectGuardianIntents,
  shouldIncludeSessionSnapshot,
} from '../src/ai/guardian/promptManager.ts';
import { guardianToolRegistry } from '../src/ai/guardian/toolRegistry.ts';
import { estimateOnDeviceTokens } from '../src/ai/localModel.ts';
import type { GuardianToolEnv } from '../src/ai/guardian/types.ts';

function createMockEnv(overrides: Partial<GuardianToolEnv> = {}): GuardianToolEnv {
  return {
    now: () => 1_700_000_000_000,
    sites: [],
    focusHistory: [],
    settings: {
      strictMode: false,
      stayInControl: false,
      theme: 'dark',
    } as any,
    guardianSession: null,
    focusSession: null,
    pendingAppeal: null,
    updateSettings: () => {},
    onStartGuardianSession: async () => {},
    onEndGuardianSession: async () => {},
    onGrantBreak: async () => {},
    onOverrideSite: async () => {},
    ...overrides,
  };
}

function createActiveSessionEnv(overrides: Partial<GuardianToolEnv> = {}): GuardianToolEnv {
  const now = 1_700_000_000_000;
  return createMockEnv({
    now: () => now,
    guardianSession: {
      id: 'gs_1',
      goal: 'Study Calculus',
      startedAt: now - 5 * 60_000,
      endsAt: now + 20 * 60_000,
      durationMinutes: 25,
      isActive: true,
      strictMode: false,
    } as any,
    ...overrides,
  });
}

test('pure greetings and general coaching stay on minimal general prompt with 0 tools', () => {
  const env = createActiveSessionEnv();
  const generalPrompts = [
    'hi',
    'Hello!',
    'Thanks so much!',
    'How do I start building better study habits?',
    'What is a browser extension?',
    'Give me 3 focus tips for today',
    'I prefer studying in silence',
    'Explain the pomodoro technique',
    'My goal in life is to write clearly',
    'I need to check my email later',
  ];

  for (const msg of generalPrompts) {
    const intents = detectGuardianIntents({ userMessage: msg, env });
    assert.deepEqual([...intents], ['general'], `Expected general-only for: "${msg}"`);
    const tools = guardianToolRegistry.selectToolsForIntents(intents);
    assert.equal(tools.length, 0, `Expected 0 tools for: "${msg}"`);

    const snapshot = createLiveSnapshotFromEnv(env, 'balanced');
    assert.equal(
      shouldIncludeSessionSnapshot(intents, snapshot),
      false,
      `Expected no session snapshot for general turn: "${msg}"`
    );

    const prompt = buildGuardianSystemPrompt({
      intents,
      selectedTools: tools,
      snapshot,
      includeLocalToolDirectiveSyntax: false,
      includeLiveSnapshot: false,
    });
    assert.ok(!prompt.includes('[[TOOL'), 'General prompt must not include [[TOOL syntax');
    assert.ok(!prompt.includes('widget'), 'General prompt must not include settings jargon');
    assert.ok(
      estimateOnDeviceTokens(prompt) <= 65,
      `General prompt too large (${estimateOnDeviceTokens(prompt)} tokens)`
    );
  }
});

test('focus intent isolates focus tools without leaking appeal, settings, or tabs tools', () => {
  const env = createMockEnv();
  const focusMessages = [
    'Start a 25 minute focus session on calculus',
    'Start a 30m focus session on coding in strict mode',
    'How much time is left?',
    'Extend by 15 minutes',
    'Switch my goal to linear algebra',
    'End my focus session',
    'Done for now',
  ];

  for (const msg of focusMessages) {
    const intents = detectGuardianIntents({ userMessage: msg, env });
    assert.equal(intents.has('focus'), true, `Expected focus intent for: "${msg}"`);
    assert.equal(intents.has('stats'), false, `Unexpected stats intent for: "${msg}"`);
    assert.equal(intents.has('settings'), false, `Unexpected settings intent for: "${msg}"`);
    assert.equal(intents.has('appeal'), false, `Unexpected appeal intent for: "${msg}"`);
    assert.equal(intents.has('tabs'), false, `Unexpected tabs intent for: "${msg}"`);

    const tools = guardianToolRegistry.selectToolsForIntents(intents);
    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      'get_focus_status',
      'get_focus_history',
      'start_focus_session',
      'extend_focus_session',
      'update_focus_goal',
      'end_focus_session',
    ]);
  }
});

test('break intent selects only the 3 break-policy tools', () => {
  const env = createActiveSessionEnv();
  const intents = detectGuardianIntents({
    userMessage: 'Can I take a 10 minute break?',
    env,
  });
  assert.deepEqual([...intents].sort(), ['break', 'general']);
  const tools = guardianToolRegistry.selectToolsForIntents(intents).map((t) => t.name);
  assert.deepEqual(tools.sort(), ['get_focus_status', 'get_usage_stats', 'grant_controlled_break']);
});

test('stats, tabs, rules, and settings intents stay strictly isolated', () => {
  const env = createMockEnv();

  const statsIntents = detectGuardianIntents({
    userMessage: 'How much time did I spend on YouTube today?',
    env,
  });
  assert.deepEqual([...statsIntents].sort(), ['general', 'stats']);
  assert.deepEqual(
    guardianToolRegistry.selectToolsForIntents(statsIntents).map((t) => t.name),
    ['get_focus_history', 'get_usage_stats']
  );

  const tabIntents = detectGuardianIntents({
    userMessage: 'What tabs do I have open right now?',
    env,
  });
  assert.deepEqual([...tabIntents].sort(), ['general', 'tabs']);
  assert.deepEqual(
    guardianToolRegistry.selectToolsForIntents(tabIntents).map((t) => t.name),
    ['get_open_tabs']
  );

  const rulesIntents = detectGuardianIntents({
    userMessage: 'Set a 30 minute daily limit on youtube.com',
    env,
  });
  assert.deepEqual([...rulesIntents].sort(), ['general', 'rules']);
  assert.deepEqual(
    guardianToolRegistry.selectToolsForIntents(rulesIntents).map((t) => t.name),
    ['get_blocking_rules', 'manage_site_rule']
  );

  const settingsMessages = [
    'Switch theme to light',
    'Turn on strict mode',
    'Allow in incognito',
    'Turn off block all sites except allowlist',
    'Set pomodoro work duration to 50 minutes and short break to 10 minutes',
    'Change cloud gemini model',
    'Delete all my app data',
  ];
  for (const msg of settingsMessages) {
    const sIntents = detectGuardianIntents({ userMessage: msg, env });
    assert.deepEqual(
      [...sIntents].sort(),
      ['general', 'settings'],
      `Expected settings-only for: "${msg}", got ${[...sIntents].join(',')}`
    );
  }
});

test('appeal intent avoids focus/rules bloat when pendingAppeal is active', () => {
  const env = createActiveSessionEnv({
    pendingAppeal: {
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=123',
      title: 'React Debugging Tutorial',
      verdict: 2,
      autoTriggered: true,
      requestedAt: 1_700_000_000_000,
    },
  });

  const intents = detectGuardianIntents({
    userMessage: 'I need this for 10 minutes to debug a React hook',
    env,
  });
  assert.deepEqual([...intents].sort(), ['appeal', 'general']);
  const tools = guardianToolRegistry.selectToolsForIntents(intents).map((t) => t.name);
  assert.deepEqual(tools.sort(), [
    'allow_site',
    'block_site',
    'get_focus_status',
    'get_open_tabs',
    'get_pending_appeal_context',
  ]);
});

test('short contextual follow-ups carry only the latest intent anchor and ignore greetings', () => {
  const env = createMockEnv();

  const followUpFocus = detectGuardianIntents({
    userMessage: 'make it 45 min',
    env,
    recentHistory: [
      { role: 'user', text: 'What is my usage today?' },
      { role: 'assistant', text: 'You spent 20m today.' },
      { role: 'user', text: 'Start a focus session on calculus' },
      { role: 'assistant', text: 'Started a 25m focus session.' },
    ],
  });
  assert.deepEqual([...followUpFocus].sort(), ['focus', 'general']);

  const followUpTheme = detectGuardianIntents({
    userMessage: 'light',
    env,
    recentHistory: [
      { role: 'user', text: 'Change theme' },
      { role: 'assistant', text: 'Which theme would you like?' },
    ],
  });
  assert.deepEqual([...followUpTheme].sort(), ['general', 'settings']);

  const thanksAfterSettings = detectGuardianIntents({
    userMessage: 'thanks!',
    env,
    recentHistory: [
      { role: 'user', text: 'Switch theme to light' },
      { role: 'assistant', text: 'Switched theme to light.' },
    ],
  });
  assert.deepEqual([...thanksAfterSettings], ['general']);

  const newGeneralQuestion = detectGuardianIntents({
    userMessage: 'How do I stay motivated?',
    env,
    recentHistory: [
      { role: 'user', text: 'Show my stats today' },
      { role: 'assistant', text: 'You browsed 40m today.' },
    ],
  });
  assert.deepEqual([...newGeneralQuestion], ['general']);
});

test('multi-intent requests preserve all matched modules cleanly', () => {
  const env = createMockEnv();
  const intents = detectGuardianIntents({
    userMessage: 'Check my usage today and start a 25m focus session on coding',
    env,
  });
  assert.deepEqual([...intents].sort(), ['focus', 'general', 'stats']);
  const tools = guardianToolRegistry.selectToolsForIntents(intents).map((t) => t.name);
  assert.ok(tools.includes('get_usage_stats'));
  assert.ok(tools.includes('start_focus_session'));
  assert.ok(!tools.includes('update_settings'));
  assert.ok(!tools.includes('allow_site'));
});

test('local tool prompt example always references an active tool and stays cacheable across ticks', () => {
  const now1 = 1_700_000_000_000;
  const now2 = now1 + 60_000;
  const env1 = createActiveSessionEnv({ now: () => now1 });
  const env2 = createActiveSessionEnv({ now: () => now2 });

  const intents = detectGuardianIntents({ userMessage: 'How much time is left?', env: env1 });
  const tools = guardianToolRegistry.selectToolsForIntents(intents);

  const prompt1 = buildGuardianSystemPrompt({
    intents,
    selectedTools: tools,
    snapshot: createLiveSnapshotFromEnv(env1, 'balanced'),
    includeLocalToolDirectiveSyntax: true,
    includeLiveSnapshot: false,
  });
  const prompt2 = buildGuardianSystemPrompt({
    intents,
    selectedTools: tools,
    snapshot: createLiveSnapshotFromEnv(env2, 'balanced'),
    includeLocalToolDirectiveSyntax: true,
    includeLiveSnapshot: false,
  });

  assert.equal(prompt1, prompt2, 'Static systemInstruction must be identical across minute ticks');
  assert.ok(!prompt1.includes('search_settings'), 'Focus prompt must not leak search_settings example');
  assert.ok(prompt1.includes('get_focus_status'), 'Focus prompt should show a focus tool example');

  const ctx = buildGuardianContextBlock(createLiveSnapshotFromEnv(env1, 'balanced'), intents);
  assert.ok(ctx.includes('Goal: "Study Calculus" (20m left)'));
});
