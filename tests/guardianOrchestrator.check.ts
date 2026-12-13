import assert from 'node:assert/strict';
import { runGuardianOrchestratorTurn } from '../src/ai/guardian/orchestrator.ts';
import { guardianToolRegistry } from '../src/ai/guardian/toolRegistry.ts';
import type { AIGenerateRequest, AIGenerateResult } from '../src/ai/types.ts';
import type { GuardianToolEnv } from '../src/ai/guardian/types.ts';

function createActiveSessionEnv(overrides: Partial<GuardianToolEnv> = {}): GuardianToolEnv {
  const now = 1_700_000_000_000;
  return {
    now: () => now,
    sites: [],
    focusHistory: [],
    settings: {
      strictMode: false,
      stayInControl: false,
      theme: 'dark',
    } as any,
    guardianSession: {
      id: 'gs_1',
      goal: 'Study Calculus',
      startedAt: now - 5 * 60_000,
      endsAt: now + 20 * 60_000,
      durationMinutes: 25,
      isActive: true,
      strictMode: false,
    } as any,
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

async function main() {
  const updatedPatches: Array<Record<string, any>> = [];
  const env = createActiveSessionEnv({
    updateSettings: (patches) => {
      updatedPatches.push(patches as Record<string, any>);
    },
  });

  // 1. General greeting
  const capturedGeneral: AIGenerateRequest[] = [];
  const generalRes = await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'hi',
      mode: 'balanced',
      env,
      inferenceMode: 'only_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedGeneral.push(req);
        return {
          text: 'Hey! Ready to help you stay focused.',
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
  assert.equal(generalRes.text, 'Hey! Ready to help you stay focused.');
  assert.equal(capturedGeneral[0].tools, undefined);
  assert.ok(!capturedGeneral[0].systemInstruction?.includes('[Session State'));
  assert.ok(!capturedGeneral[0].systemInstruction?.includes('[Tools]'));
  assert.equal(capturedGeneral[0].contents?.[0]?.parts?.[0]?.text, 'hi');
  console.log('1. General greeting passed');

  // 2. Settings on-device turn
  console.log('2. Starting settings turn...');
  const capturedSettings: AIGenerateRequest[] = [];
  let settingsCall = 0;
  const settingsRes = await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'switch theme to light',
      mode: 'balanced',
      env,
      inferenceMode: 'only_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedSettings.push(req);
        settingsCall++;
        console.log('2. streamFn call', settingsCall);
        return {
          text:
            settingsCall === 1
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
  console.log('2. Settings result:', settingsRes.text, 'patches:', updatedPatches);
  console.log('2. contents0:', JSON.stringify(capturedSettings[0].contents?.[0]));
  assert.equal(settingsRes.text, 'Switched your theme to light.');
  assert.deepEqual(updatedPatches, [{ theme: 'light' }]);
  assert.ok(!capturedSettings[0].systemInstruction?.includes('[Live Settings —'));
  assert.ok(!capturedSettings[0].systemInstruction?.includes('[Session State'));
  assert.ok(
    String(capturedSettings[0].contents?.[0]?.parts?.[0]?.text || '').includes('[Live Settings')
  );
  assert.ok(
    String(capturedSettings[0].contents?.[0]?.parts?.[0]?.text || '').includes(
      'User: switch theme to light'
    )
  );
  console.log('2. Settings pre-grounded turn passed');

  // 3. Pending appeal turn
  const appealEnv = createActiveSessionEnv({
    pendingAppeal: {
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=abc',
      title: 'TS Tutorial',
      verdict: 2,
      autoTriggered: true,
      requestedAt: 1_700_000_000_000,
    },
  });
  const capturedAppeal: AIGenerateRequest[] = [];
  let appealCall = 0;
  const appealRes = await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'I need this for debugging',
      mode: 'balanced',
      env: appealEnv,
      inferenceMode: 'only_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedAppeal.push(req);
        appealCall++;
        return {
          text:
            appealCall === 1
              ? '[[TOOL:{"name":"allow_site","args":{"domain":"youtube.com","durationMinutes":10}}]]'
              : 'Allowed YouTube for 10 minutes.',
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
  assert.equal(appealRes.appealResolved, 'allowed');
  assert.ok(!capturedAppeal[0].systemInstruction?.includes('get_pending_appeal_context'));
  assert.ok(!capturedAppeal[0].systemInstruction?.includes('[Focus]'));
  assert.ok(!capturedAppeal[0].systemInstruction?.includes('[Rules & Daily Limits]'));
  assert.ok(
    String(capturedAppeal[0].contents?.[0]?.parts?.[0]?.text || '').includes('[Pending Appeal]')
  );
  console.log('3. Pending appeal turn passed');

  // 4. Static systemInstruction across focus minute ticks (KV cache stability)
  const t1 = 1_700_000_000_000;
  const t2 = t1 + 60_000;
  const capturedTick1: AIGenerateRequest[] = [];
  const capturedTick2: AIGenerateRequest[] = [];
  await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'How much time is left?',
      mode: 'balanced',
      env: createActiveSessionEnv({ now: () => t1 }),
      inferenceMode: 'only_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedTick1.push(req);
        return {
          text: 'You have 20 minutes remaining.',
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
  await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'How much time is left?',
      mode: 'balanced',
      env: createActiveSessionEnv({ now: () => t2 }),
      inferenceMode: 'only_on_device',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedTick2.push(req);
        return {
          text: 'You have 19 minutes remaining.',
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
  assert.equal(capturedTick1[0].systemInstruction, capturedTick2[0].systemInstruction);
  assert.ok(String(capturedTick1[0].contents?.[0]?.parts?.[0]?.text).includes('20m left'));
  assert.ok(String(capturedTick2[0].contents?.[0]?.parts?.[0]?.text).includes('19m left'));
  console.log('4. KV-cache static systemInstruction across ticks passed');

  // 5. Cloud tool selection stays minimal for break & tabs
  const capturedCloudBreak: AIGenerateRequest[] = [];
  await runGuardianOrchestratorTurn(
    {
      history: [],
      userMessage: 'Can I take a 10 min break?',
      mode: 'balanced',
      env,
      inferenceMode: 'prefer_in_cloud',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        capturedCloudBreak.push(req);
        return {
          text: 'Take a 10 minute break.',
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
  assert.deepEqual(
    (capturedCloudBreak[0].tools || []).map((t) => t.name).sort(),
    ['get_focus_status', 'get_usage_stats', 'grant_controlled_break']
  );
  console.log('5. Cloud break tool isolation passed');

  // 6. All Cloud FunctionDeclaration schemas serialize cleanly for Gemini API
  const serializedDecls = JSON.parse(JSON.stringify(guardianToolRegistry.getAllDeclarations())) as Array<{
    name: string;
    parameters?: { type?: string; properties?: Record<string, any>; required?: string[]; optionalProperties?: string[] };
  }>;
  const zeroArgTools = new Set([
    'get_focus_status',
    'get_settings',
    'get_pending_appeal_context',
    'get_blocking_rules',
  ]);
  for (const decl of serializedDecls) {
    if (zeroArgTools.has(decl.name)) {
      assert.equal(decl.parameters, undefined, `${decl.name} must omit empty parameters`);
    } else {
      assert.ok(decl.parameters, `${decl.name} must define parameters`);
      assert.ok(
        decl.parameters.properties && Object.keys(decl.parameters.properties).length > 0,
        `${decl.name} must have non-empty properties`
      );
      assert.equal(
        decl.parameters.optionalProperties,
        undefined,
        `${decl.name} must not leak optionalProperties after toJSON()`
      );
    }
  }
  const byName = new Map(serializedDecls.map((d) => [d.name, d]));
  assert.equal(byName.get('update_settings')?.parameters?.required, undefined);
  assert.equal(byName.get('get_usage_stats')?.parameters?.required, undefined);
  assert.equal(byName.get('get_open_tabs')?.parameters?.required, undefined);
  assert.equal(byName.get('get_focus_history')?.parameters?.required, undefined);
  assert.equal(byName.get('end_focus_session')?.parameters?.required, undefined);
  assert.deepEqual(byName.get('start_focus_session')?.parameters?.required, ['goal', 'durationMinutes']);
  assert.deepEqual(byName.get('manage_site_rule')?.parameters?.required, ['operation', 'target']);
  assert.deepEqual(byName.get('allow_site')?.parameters?.required, ['domain']);
  assert.deepEqual(byName.get('block_site')?.parameters?.required, ['domain']);
  assert.deepEqual(byName.get('grant_controlled_break')?.parameters?.required, ['minutes']);
  assert.deepEqual(byName.get('search_settings')?.parameters?.required, ['query']);
  console.log('6. Cloud tool schema serialization passed');

  // 7. Cloud native function calling round-trip uses role: 'user', preserves call.id & thoughtSignature, and omits temperature
  const cloudReqs: AIGenerateRequest[] = [];
  let cloudRound = 0;
  const cloudUpdates: Array<Record<string, any>> = [];
  const cloudToolEnv = createActiveSessionEnv({
    updateSettings: (patches) => {
      cloudUpdates.push(patches as Record<string, any>);
    },
  });
  const cloudRes = await runGuardianOrchestratorTurn(
    {
      history: [{ role: 'assistant', text: 'How can I help with your settings?' }],
      userMessage: 'Switch theme to light',
      mode: 'balanced',
      env: cloudToolEnv,
      inferenceMode: 'prefer_in_cloud',
    },
    {
      streamFn: async (req): Promise<AIGenerateResult<unknown>> => {
        cloudReqs.push({
          ...req,
          contents: req.contents ? JSON.parse(JSON.stringify(req.contents)) : undefined,
        });
        cloudRound++;
        if (cloudRound === 1) {
          const fakeCall = { id: 'call_theme_1', name: 'update_settings', args: { theme: 'light' } };
          return {
            text: '',
            source: 'in_cloud',
            role: 'guardian-chat',
            model: 'gemini-3.5-flash-lite',
            backend: 'google_ai',
            latencyMs: 10,
            fallbackUsed: false,
            rawResponse: {
              functionCalls: () => [fakeCall],
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ functionCall: fakeCall, thoughtSignature: 'sig_abc' }],
                  },
                },
              ],
            },
          };
        }
        return {
          text: 'Switched your theme to light.',
          source: 'in_cloud',
          role: 'guardian-chat',
          model: 'gemini-3.5-flash-lite',
          backend: 'google_ai',
          latencyMs: 10,
          fallbackUsed: false,
          rawResponse: {
            functionCalls: () => [],
            candidates: [{ content: { role: 'model', parts: [{ text: 'Switched your theme to light.' }] } }],
          },
        };
      },
    }
  );
  assert.equal(cloudRes.text, 'Switched your theme to light.');
  assert.deepEqual(cloudUpdates, [{ theme: 'light' }]);
  assert.equal(cloudReqs[0].generationConfig?.temperature, undefined);
  assert.equal(cloudReqs[0].contents?.[0]?.role, 'user');
  const round2Contents = cloudReqs[1].contents || [];
  const fnRespTurn = round2Contents[round2Contents.length - 1];
  assert.equal(fnRespTurn.role, 'user');
  assert.equal((fnRespTurn.parts[0] as any).functionResponse?.id, 'call_theme_1');
  assert.equal((fnRespTurn.parts[0] as any).functionResponse?.name, 'update_settings');
  const modelCallTurn = round2Contents[round2Contents.length - 2];
  assert.equal(modelCallTurn.role, 'model');
  assert.equal((modelCallTurn.parts[0] as any).thoughtSignature, 'sig_abc');
  console.log('7. Cloud native functionResponse & generationConfig passed');
}

main()
  .then(() => {
    console.log('ALL PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.log('FAILED:', err?.message || String(err));
    process.exit(1);
  });
