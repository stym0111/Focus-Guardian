import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelConversationWindow,
  buildRollingSummary,
} from '../src/ai/guardian/contextManager.ts';
import { guardianAIService } from '../src/ai/guardian/service.ts';
import type { ChatMessage } from '../src/components/guardian/types.ts';
import type { AIGenerateRequest, AIGenerateResult } from '../src/ai/types.ts';
import type { GuardianToolEnv } from '../src/ai/guardian/types.ts';

function msg(
  id: string,
  role: 'user' | 'assistant',
  content: string,
  extra: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    role,
    content,
    timestamp: 1_700_000_000_000,
    status: 'complete',
    ...extra,
  };
}

function createEnv(): GuardianToolEnv {
  return {
    now: () => 1_700_000_000_000,
    sites: [],
    focusHistory: [],
    settings: { strictMode: false, stayInControl: false, theme: 'dark' } as any,
    guardianSession: null,
    focusSession: null,
    pendingAppeal: null,
    updateSettings: () => {},
    onStartGuardianSession: async () => {},
    onEndGuardianSession: async () => {},
    onGrantBreak: async () => {},
    onOverrideSite: async () => {},
  };
}

test('buildModelConversationWindow does not duplicate rollingSummary across turns 11..14', () => {
  const history: ChatMessage[] = [
    msg('m1', 'user', 'My goal today is finishing the calculus problem set.'),
    msg('m2', 'assistant', 'Got it, I will help keep you on calculus.', {
      toolActions: ['Started 25m session: "Calculus problem set"'],
    }),
    msg('m3', 'user', 'thanks'),
    msg('m4', 'assistant', 'Anytime!'),
    msg('m5', 'user', 'Block reddit.com permanently'),
    msg('m6', 'assistant', 'Added reddit.com to your blocklist.', {
      toolActions: ['Added reddit.com to permanent blocklist.'],
    }),
    msg('m7', 'user', 'Check my usage today'),
    msg('m8', 'assistant', 'You spent 35m browsing today.'),
    msg('m9', 'user', 'Switch theme to light'),
    msg('m10', 'assistant', 'Switched theme to light.'),
    msg('m11', 'user', 'What is my remaining focus time?'),
    msg('m12', 'assistant', '15 minutes left.'),
  ];

  // Turn 13 (12 prior msgs -> 2 older msgs: m1, m2)
  const w1 = buildModelConversationWindow(history, undefined, 10, undefined);
  assert.equal(w1.recentHistory.length, 10);
  assert.equal(w1.nextRollingSummaryCursorId, 'm2');
  assert.ok(w1.rollingSummary?.includes('calculus problem set'));
  assert.ok(w1.rollingSummary?.includes('Started 25m session'));

  // Turn 14 (14 prior msgs -> 4 older msgs: m1..m4)
  const history14 = [
    ...history,
    msg('m13', 'user', 'Extend by 10 minutes'),
    msg('m14', 'assistant', 'Extended focus session by 10 minutes.'),
  ];
  const w2 = buildModelConversationWindow(
    history14,
    w1.rollingSummary,
    10,
    w1.nextRollingSummaryCursorId
  );
  assert.equal(w2.nextRollingSummaryCursorId, 'm4');

  // Initial goal must appear exactly ONCE (no quadratic duplication)
  const occurrences = (w2.rollingSummary || '').split('calculus problem set').length - 1;
  assert.equal(occurrences, 1);
  // Filler "thanks" should not pollute the summary
  assert.ok(!w2.rollingSummary?.includes('User: thanks'));
});

test('buildModelConversationWindow clears stale summary when edited back <= maxRecent and heals legacy summaries', () => {
  const history: ChatMessage[] = Array.from({ length: 12 }, (_, idx) =>
    msg(`m${idx + 1}`, idx % 2 === 0 ? 'user' : 'assistant', `Turn ${idx + 1} content`)
  );

  // Legacy thread has a duplicated summary string and no cursorId
  const legacyWindow = buildModelConversationWindow(
    history,
    'User: Turn 1 content | User: Turn 1 content | User: Turn 1 content',
    10,
    undefined
  );
  const turn1Count = (legacyWindow.rollingSummary || '').split('Turn 1 content').length - 1;
  assert.equal(turn1Count, 1);

  // Edited back to 6 messages -> rollingSummary cleared
  const editedWindow = buildModelConversationWindow(
    history.slice(0, 6),
    legacyWindow.rollingSummary,
    10,
    legacyWindow.nextRollingSummaryCursorId
  );
  assert.equal(editedWindow.rollingSummary, undefined);
  assert.equal(editedWindow.nextRollingSummaryCursorId, undefined);
});

test('buildRollingSummary preserves initial anchor and trims cleanly at boundaries', () => {
  const older: ChatMessage[] = [
    msg('a0', 'user', 'Initial goal: study distributed systems consensus protocols'),
    ...Array.from({ length: 15 }, (_, idx) =>
      msg(
        `a${idx + 1}`,
        idx % 2 === 0 ? 'user' : 'assistant',
        `Detailed discussion message number ${idx + 1} about replication and Raft leader election.`
      )
    ),
  ];

  const summary = buildRollingSummary(older);
  assert.ok(summary);
  assert.ok(summary.length <= 900);
  assert.ok(summary.startsWith('User: Initial goal: study distributed systems'));
  assert.ok(summary.includes('number 15'));
});

test('sendMessageStream preserves toolActions, enforces Cloud token budget, and enforces user-first alternating roles', async () => {
  const hugeFiller = 'word '.repeat(600); // ~850 tokens per message
  const messagesBeforeTurn: ChatMessage[] = [
    // Message outside MAX_RECENT_TURNS=10 -> summarized into rollingSummary
    msg('x_pre', 'user', 'Earlier goal: prepare system design notes'),
    // Leading assistant message in recentHistory + errored message creating user->user gap
    msg('x0', 'assistant', 'Appeal opened for youtube.com'),
    msg('x1', 'user', `Earlier context ${hugeFiller}`),
    msg('x2', 'assistant', 'Err', { error: true }),
    msg('x3', 'user', `Follow-up context ${hugeFiller}`),
    msg('x4', 'assistant', `Middle answer ${hugeFiller}`),
    msg('x5', 'user', `Another turn ${hugeFiller}`),
    msg('x6', 'assistant', `More output ${hugeFiller}`),
    msg('x7', 'user', `Recent turn ${hugeFiller}`),
    msg('x8', 'assistant', `Recent reply ${hugeFiller}`),
    msg('x9', 'user', 'Did you switch my theme?'),
    msg('x10', 'assistant', 'Yes, done.', {
      toolActions: ['Updated: theme'],
    }),
  ];

  const captured: AIGenerateRequest[] = [];
  const res = await guardianAIService.sendMessageStream(
    {
      messagesBeforeTurn,
      userMessage: 'Okay, now explain why focus matters',
      mode: 'balanced',
      env: createEnv(),
      inferenceMode: 'prefer_in_cloud',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        captured.push(req);
        return {
          text: 'Focus reduces context switching.',
          source: 'in_cloud',
          role: 'guardian-chat',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 5,
          fallbackUsed: false,
        };
      },
    }
  );

  assert.equal(res.text, 'Focus reduces context switching.');
  const contents = captured[0].contents || [];
  assert.ok(contents.length >= 2);
  // First content turn must always be 'user'
  assert.equal(contents[0].role, 'user');
  // Roles must strictly alternate
  for (let i = 1; i < contents.length; i++) {
    assert.notEqual(contents[i].role, contents[i - 1].role);
  }
  // Rolling summary must be preserved despite large recent messages
  const allText = contents
    .map((c) => c.parts.map((p: any) => p.text || '').join(''))
    .join('\n');
  assert.ok(allText.includes('[Earlier conversation summary]'));
  // Recent assistant turn includes persisted toolActions
  assert.ok(allText.includes('[Tools run: Updated: theme]'));
  // Cloud token budget kept huge history bounded (didn't send all ~5000 tokens of filler)
  assert.ok(allText.length < 24_000, `Expected bounded Cloud prompt, got ${allText.length} chars`);
});
