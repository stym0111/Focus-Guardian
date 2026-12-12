import type { Content, Part } from 'firebase/ai';
import type { AIGenerateRequest, AIGenerateResult, AIGenerateStreamCallbacks } from '../types';
import { aiService } from '../service';
import { normalizeCloudModel, normalizeInferencePreference } from '../config';
import {
  checkOnDeviceAvailability,
  DEFAULT_ON_DEVICE_INPUT_TOKEN_BUDGET,
  estimateOnDeviceTokens,
  hasDirectLanguageModelApi,
} from '../localModel';
import type { GuardianActionCard } from '../../components/guardian/types';
import { guardianToolRegistry } from './toolRegistry';
import { guardianToolExecutor } from './toolExecutor';
import {
  buildGuardianContextBlock,
  buildGuardianSystemPrompt,
  createLiveSnapshotFromEnv,
  detectGuardianIntents,
} from './promptManager';
import type {
  GuardianConfirmationDescriptor,
  GuardianOrchestratorTurnInput,
  GuardianOrchestratorTurnOutput,
  GuardianToolEnv,
  GuardianToolExecutionResult,
} from './types';

export type AIStreamFn = (
  request: AIGenerateRequest,
  callbacks?: AIGenerateStreamCallbacks
) => Promise<AIGenerateResult<unknown>>;

export interface ExtractedDirective {
  name: string;
  args: Record<string, any>;
}

const TOOL_MARKER_PREFIX = '[[TOOL:';

const TOOL_PROGRESS_LABELS: Record<string, string> = {
  get_open_tabs: 'Checking open tabs…',
  get_usage_stats: 'Reading usage stats…',
  get_focus_status: 'Checking focus status…',
  get_focus_history: 'Reading focus history…',
  get_blocking_rules: 'Checking blocking rules…',
  manage_site_rule: 'Updating site rule…',
  get_settings: 'Reading extension settings…',
  explain_setting: 'Checking setting details…',
  update_settings: 'Updating settings…',
  get_pending_appeal_context: 'Reviewing appeal details…',
  allow_site: 'Allowing site access…',
  block_site: 'Applying site block…',
  start_focus_session: 'Starting focus session…',
  extend_focus_session: 'Extending focus session…',
  update_focus_goal: 'Updating focus goal…',
  end_focus_session: 'Ending focus session…',
  grant_controlled_break: 'Setting up break…',
};

function getFriendlyToolProgressLabel(toolName: string): string {
  return TOOL_PROGRESS_LABELS[toolName] || 'Checking extension state…';
}

/**
 * Strips complete `[[TOOL:{...}]]` blocks (supporting nested braces & quoted strings)
 * as well as incomplete trailing marker prefixes while streaming so internal syntax
 * never flashes in visible chat bubbles.
 */
export function stripInternalDirectives(fullText: string): {
  visibleText: string;
  toolDirectives: ExtractedDirective[];
  hadMalformedDirective: boolean;
} {
  const toolDirectives: ExtractedDirective[] = [];
  let hadMalformedDirective = false;
  let result = '';
  let i = 0;

  while (i < fullText.length) {
    const markerIdx = fullText.indexOf(TOOL_MARKER_PREFIX, i);
    if (markerIdx === -1) {
      result += fullText.slice(i);
      break;
    }

    result += fullText.slice(i, markerIdx);
    const jsonStart = markerIdx + TOOL_MARKER_PREFIX.length;

    // Scan balanced JSON object {...}
    let braceStart = jsonStart;
    while (braceStart < fullText.length && /\s/.test(fullText[braceStart])) {
      braceStart++;
    }

    if (braceStart >= fullText.length || fullText[braceStart] !== '{') {
      // Partial prefix at end of stream or malformed start
      if (braceStart >= fullText.length) {
        // Incomplete streaming marker -> hide rest
        i = fullText.length;
        break;
      }
      hadMalformedDirective = true;
      // Skip past '[[TOOL:' so we don't print raw marker
      const closeIdx = fullText.indexOf(']]', markerIdx);
      if (closeIdx !== -1) {
        i = closeIdx + 2;
      } else {
        i = fullText.length;
      }
      continue;
    }

    let depth = 0;
    let inString = false;
    let escaped = false;
    let jsonEnd = -1;

    for (let pos = braceStart; pos < fullText.length; pos++) {
      const ch = fullText[pos];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          jsonEnd = pos;
          break;
        }
      }
    }

    if (jsonEnd === -1) {
      // Incomplete JSON during streaming -> strip remainder cleanly
      i = fullText.length;
      break;
    }

    // Look for closing ']]'
    let afterJson = jsonEnd + 1;
    while (afterJson < fullText.length && /\s/.test(fullText[afterJson])) {
      afterJson++;
    }

    if (fullText.slice(afterJson, afterJson + 2) === ']]') {
      const jsonSlice = fullText.slice(braceStart, jsonEnd + 1);
      try {
        const parsed = JSON.parse(jsonSlice);
        if (parsed && typeof parsed.name === 'string') {
          toolDirectives.push({
            name: parsed.name,
            args: parsed.args && typeof parsed.args === 'object' ? parsed.args : {},
          });
        } else {
          hadMalformedDirective = true;
        }
      } catch {
        hadMalformedDirective = true;
      }
      i = afterJson + 2;
    } else if (afterJson >= fullText.length || fullText.slice(afterJson) === ']') {
      // Streaming right before ']]' arrives
      i = fullText.length;
      break;
    } else {
      hadMalformedDirective = true;
      i = jsonEnd + 1;
    }
  }

  // Strip any partial prefix of `[[TOOL:` at the very end of the visible text while streaming
  for (let len = TOOL_MARKER_PREFIX.length - 1; len >= 1; len--) {
    const partial = TOOL_MARKER_PREFIX.slice(0, len);
    if (result.endsWith(partial)) {
      result = result.slice(0, result.length - len);
      break;
    }
  }

  return {
    visibleText: result.replace(/^\s+/, ''),
    toolDirectives,
    hadMalformedDirective,
  };
}

function toActionCard(desc: GuardianConfirmationDescriptor): GuardianActionCard {
  return {
    id: `card_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: desc.kind,
    title: desc.title,
    summary: desc.summary,
    meta: desc.meta,
    primaryLabel: desc.primaryLabel,
    secondaryLabel: desc.secondaryLabel,
    status: 'pending',
    goalText: desc.goalText,
    pendingTool: desc.pendingTool,
  };
}

function buildConversationContents(params: {
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  rollingSummary?: string;
  liveContextBlock?: string;
  userMessage: string;
  maxTokenBudget?: number;
}): Content[] {
  const userTurnText = params.liveContextBlock
    ? `${params.liveContextBlock}\n\nUser message: ${params.userMessage}`
    : params.userMessage;

  const currentUserTurn: Content = {
    role: 'user',
    parts: [{ text: userTurnText }],
  };

  if (!params.maxTokenBudget || params.maxTokenBudget <= 0) {
    const contents: Content[] = [];
    if (params.rollingSummary && params.rollingSummary.trim()) {
      contents.push({
        role: 'user',
        parts: [{ text: `[Earlier conversation summary]\n${params.rollingSummary.trim()}` }],
      });
      contents.push({
        role: 'model',
        parts: [{ text: 'Understood.' }],
      });
    }
    for (const msg of params.history) {
      if (!msg.text.trim()) continue;
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.text }],
      });
    }
    contents.push(currentUserTurn);
    return contents;
  }

  let usedTokens = estimateOnDeviceTokens(userTurnText) + 4;
  const keptHistory: Content[] = [];

  for (let i = params.history.length - 1; i >= 0; i--) {
    const msg = params.history[i];
    if (!msg.text.trim()) continue;
    const msgTokens = estimateOnDeviceTokens(msg.text) + 4;
    if (usedTokens + msgTokens > params.maxTokenBudget) {
      break;
    }
    usedTokens += msgTokens;
    keptHistory.unshift({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.text }],
    });
  }

  const contents: Content[] = [];
  if (params.rollingSummary && params.rollingSummary.trim()) {
    const summaryText = `[Earlier conversation summary]\n${params.rollingSummary.trim()}`;
    const summaryTokens = estimateOnDeviceTokens(summaryText) + 12;
    if (usedTokens + summaryTokens <= params.maxTokenBudget) {
      contents.push({
        role: 'user',
        parts: [{ text: summaryText }],
      });
      contents.push({
        role: 'model',
        parts: [{ text: 'Understood.' }],
      });
    }
  }

  contents.push(...keptHistory, currentUserTurn);
  return contents;
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  return (err as any).name === 'AbortError';
}

export async function runGuardianOrchestratorTurn(
  input: GuardianOrchestratorTurnInput,
  deps?: { streamFn?: AIStreamFn }
): Promise<GuardianOrchestratorTurnOutput> {
  const streamFn: AIStreamFn = deps?.streamFn || ((req, cb) => aiService.generateStream(req, cb));
  const inferenceMode = normalizeInferencePreference(
    input.inferenceMode || input.env.settings?.aiInferenceMode
  );
  const cloudModel = normalizeCloudModel(
    input.cloudModel || input.env.settings?.aiCloudModel
  );

  const intents = detectGuardianIntents({
    userMessage: input.userMessage,
    attachment: input.attachment,
    env: input.env,
    recentHistory: input.history,
  });

  const selectedTools = guardianToolRegistry.selectToolsForIntents(intents);
  const declarations = selectedTools.map((t) => t.declaration);
  const hasTools = selectedTools.length > 0;
  const snapshot = createLiveSnapshotFromEnv(input.env, input.mode, input.attachment);
  const liveContextBlock = buildGuardianContextBlock(snapshot);

  let lastFallbackUsed = false;
  let lastFallbackReason: string | undefined;

  // When tools are needed, choose whether to start on-device ([[TOOL:...]]) or in-cloud (native tools)
  // so every inference preference (prefer_on_device, prefer_in_cloud, only_on_device) is respected.
  let toolRoute: 'on_device' | 'in_cloud' | null = null;
  let allowToolRouteFallback = false;

  if (hasTools) {
    if (inferenceMode === 'only_on_device') {
      toolRoute = 'on_device';
    } else if (inferenceMode === 'prefer_on_device') {
      const canUseLocal =
        Boolean(deps?.streamFn) ||
        (hasDirectLanguageModelApi() &&
          !aiService.isRoleCoolingDown('guardian-chat') &&
          (await checkOnDeviceAvailability()) === 'available');
      if (canUseLocal) {
        toolRoute = 'on_device';
        allowToolRouteFallback = true;
      } else {
        toolRoute = 'in_cloud';
        lastFallbackUsed = true;
        lastFallbackReason = aiService.isRoleCoolingDown('guardian-chat')
          ? 'On-device inference temporarily bypassed after repeated failures'
          : 'On-device model unavailable; routed to cloud';
      }
    } else {
      // prefer_in_cloud
      toolRoute = 'in_cloud';
      allowToolRouteFallback = Boolean(deps?.streamFn) || hasDirectLanguageModelApi();
    }
  }

  const buildTurnSetup = (route: 'on_device' | 'in_cloud' | null) => {
    const useLocalTextTools = hasTools && route === 'on_device';
    const useNativeCloudTools = hasTools && route === 'in_cloud';
    const effectiveInferenceMode =
      route === 'on_device'
        ? 'only_on_device'
        : route === 'in_cloud'
        ? 'prefer_in_cloud'
        : inferenceMode;

    const systemInstruction = buildGuardianSystemPrompt({
      intents,
      selectedTools,
      includeLocalToolDirectiveSyntax: useLocalTextTools,
      includeLiveSnapshot: false,
    });

    const targetsOnDevice =
      effectiveInferenceMode === 'only_on_device' ||
      effectiveInferenceMode === 'prefer_on_device';
    const maxOnDeviceTokenBudget = targetsOnDevice
      ? Math.max(
          512,
          DEFAULT_ON_DEVICE_INPUT_TOKEN_BUDGET -
            estimateOnDeviceTokens(systemInstruction) -
            256
        )
      : undefined;

    const contents = buildConversationContents({
      history: input.history,
      rollingSummary: input.rollingSummary,
      liveContextBlock,
      userMessage: input.userMessage,
      maxTokenBudget: maxOnDeviceTokenBudget,
    });

    return {
      useLocalTextTools,
      useNativeCloudTools,
      effectiveInferenceMode,
      systemInstruction,
      contents,
    };
  };

  let turnSetup = buildTurnSetup(toolRoute);
  let { useLocalTextTools, useNativeCloudTools, effectiveInferenceMode, systemInstruction, contents } =
    turnSetup;

  const executedSummaries: string[] = [];
  const seenCalls = new Set<string>();
  let latestVisibleText = '';
  let lastSource: 'on_device' | 'in_cloud' = 'in_cloud';
  let pendingActionCard: GuardianActionCard | undefined;
  let appealResolved: 'allowed' | 'blocked' | undefined;

  const MAX_ROUNDS = 4;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (input.signal?.aborted) {
      return {
        text: latestVisibleText.trim(),
        source: lastSource,
        toolActions: executedSummaries,
        actionCard: pendingActionCard,
        aborted: true,
        appealResolved,
      };
    }

    let streamResult: AIGenerateResult<unknown>;
    try {
      streamResult = await streamFn(
        {
          role: 'guardian-chat',
          systemInstruction,
          contents,
          ...(useNativeCloudTools ? { tools: declarations } : {}),
          inferenceMode: effectiveInferenceMode,
          cloudModel,
          signal: input.signal,
          generationConfig: {
            temperature: 0.4,
          },
        },
        {
          onChunk: (_delta, accumulated) => {
            if (input.signal?.aborted) return;
            const { visibleText } = stripInternalDirectives(accumulated);
            if (visibleText) {
              latestVisibleText = visibleText;
              input.onTextUpdate?.(visibleText);
            }
          },
        }
      );
    } catch (err) {
      if (isAbortLikeError(err, input.signal)) {
        return {
          text: latestVisibleText.trim(),
          source: lastSource,
          toolActions: executedSummaries,
          actionCard: pendingActionCard,
          aborted: true,
          appealResolved,
        };
      }

      if (
        hasTools &&
        allowToolRouteFallback &&
        round === 0 &&
        executedSummaries.length === 0 &&
        !latestVisibleText
      ) {
        const nextRoute = toolRoute === 'on_device' ? 'in_cloud' : 'on_device';
        const canFallback =
          nextRoute === 'in_cloud' ||
          Boolean(deps?.streamFn) ||
          (hasDirectLanguageModelApi() && (await checkOnDeviceAvailability()) === 'available');

        if (canFallback) {
          allowToolRouteFallback = false;
          toolRoute = nextRoute;
          lastFallbackUsed = true;
          lastFallbackReason = err instanceof Error ? err.message : String(err);
          turnSetup = buildTurnSetup(toolRoute);
          ({
            useLocalTextTools,
            useNativeCloudTools,
            effectiveInferenceMode,
            systemInstruction,
            contents,
          } = turnSetup);
          round--;
          continue;
        }
      }

      throw err;
    }

    lastSource = streamResult.source;
    if (streamResult.fallbackUsed) {
      lastFallbackUsed = true;
      lastFallbackReason = streamResult.fallbackReason;
    }
    const aggregated = streamResult.rawResponse as any;

    const recordExecutionOutcome = (execRes: GuardianToolExecutionResult) => {
      executedSummaries.push(execRes.summary);
      input.onToolAction?.(execRes.summary);
      if (execRes.requiresConfirmation && execRes.confirmationAction && !pendingActionCard) {
        pendingActionCard = toActionCard(execRes.confirmationAction);
      }
      if (execRes.ok && execRes.tool === 'allow_site') {
        appealResolved = 'allowed';
      } else if (execRes.ok && execRes.tool === 'block_site') {
        appealResolved = 'blocked';
      }
    };

    // 1. Check native Gemini function calls (cloud)
    let nativeCalls: any[] = [];
    try {
      const parsedCalls =
        typeof aggregated?.functionCalls === 'function' ? aggregated.functionCalls() : [];
      if (Array.isArray(parsedCalls)) {
        nativeCalls = parsedCalls;
      }
    } catch {
      nativeCalls = [];
    }

    const finishReason = aggregated?.candidates?.[0]?.finishReason;
    const blockReason = aggregated?.promptFeedback?.blockReason;
    const isSafetyBlocked =
      finishReason === 'SAFETY' ||
      finishReason === 'PROHIBITED_CONTENT' ||
      finishReason === 'BLOCKLIST' ||
      finishReason === 'RECITATION' ||
      Boolean(blockReason);

    if (isSafetyBlocked && nativeCalls.length === 0 && !streamResult.text.trim()) {
      return {
        text:
          latestVisibleText.trim() ||
          "I couldn't respond to that message because it triggered a safety filter. Try rephrasing your question or focus goal.",
        source: lastSource,
        toolActions: executedSummaries,
        actionCard: pendingActionCard,
        appealResolved,
        fallbackUsed: lastFallbackUsed || undefined,
        fallbackReason: lastFallbackReason,
      };
    }

    if (nativeCalls.length > 0) {
      const modelParts: Part[] = aggregated.candidates?.[0]?.content?.parts || [];
      contents.push({ role: 'model', parts: modelParts });

      const responseParts: Part[] = [];
      let executedAnyNew = false;

      for (const call of nativeCalls) {
        const callArgs = (call.args as Record<string, any>) || {};
        const dedupKey = `${call.name}::${JSON.stringify(callArgs)}`;

        let execRes: GuardianToolExecutionResult;
        if (seenCalls.has(dedupKey)) {
          execRes = {
            ok: false,
            tool: call.name,
            riskLevel: 'read_only',
            summary: `Skipped duplicate ${call.name}`,
            data: { ok: false, error: 'Duplicate tool call already executed in this turn.' },
          };
        } else {
          seenCalls.add(dedupKey);
          executedAnyNew = true;
          input.onToolStatus?.(getFriendlyToolProgressLabel(call.name));
          execRes = await guardianToolExecutor.execute(call.name, callArgs, input.env);
          recordExecutionOutcome(execRes);
        }

        responseParts.push({
          functionResponse: {
            name: call.name,
            response: execRes.data,
          },
        });
      }

      contents.push({ role: 'function', parts: responseParts });
      if (!executedAnyNew && round >= MAX_ROUNDS - 1) break;
      continue;
    }

    // 2. Check structured [[TOOL:{...}]] directives (on-device Nano / fallback)
    const { visibleText, toolDirectives, hadMalformedDirective } = stripInternalDirectives(
      streamResult.text
    );

    if (toolDirectives.length > 0) {
      const resultsLog: string[] = [];
      for (const directive of toolDirectives) {
        const dedupKey = `${directive.name}::${JSON.stringify(directive.args || {})}`;
        let execRes: GuardianToolExecutionResult;
        if (seenCalls.has(dedupKey)) {
          execRes = {
            ok: false,
            tool: directive.name,
            riskLevel: 'read_only',
            summary: `Skipped duplicate ${directive.name}`,
            data: { ok: false, error: 'Duplicate tool call already executed in this turn.' },
          };
        } else {
          seenCalls.add(dedupKey);
          input.onToolStatus?.(getFriendlyToolProgressLabel(directive.name));
          execRes = await guardianToolExecutor.execute(
            directive.name,
            directive.args || {},
            input.env
          );
          recordExecutionOutcome(execRes);
        }
        resultsLog.push(`Tool ${directive.name}: ${JSON.stringify(execRes.data)}`);
      }

      contents.push({
        role: 'model',
        parts: [{ text: visibleText || 'Checking extension state.' }],
      });
      contents.push({
        role: 'user',
        parts: [
          {
            text: `[Internal Tool Results — summarize clearly in human language without printing JSON or [[TOOL]] syntax]\n${resultsLog.join(
              '\n'
            )}`,
          },
        ],
      });
      continue;
    }

    // Recover once if model emitted malformed tool syntax and produced nothing readable
    if (hadMalformedDirective && !visibleText.trim() && round < MAX_ROUNDS - 1) {
      contents.push({ role: 'model', parts: [{ text: 'Invalid tool call format.' }] });
      contents.push({
        role: 'user',
        parts: [
          {
            text: '[System Correction] Reply cleanly in plain language or use exact format [[TOOL:{"name":"tool_name","args":{}}]].',
          },
        ],
      });
      continue;
    }

    // Enforce real tool execution if model claims an appeal/site decision without calling allow_site/block_site
    const hasAppealTools = selectedTools.some(
      (t) => t.name === 'allow_site' || t.name === 'block_site'
    );
    const claimsAppealDecision =
      /\b(i['’]?ve|i have|we['’]?ve|now|successfully)\s+(allowed|unblocked|granted|permitted|approved|blocked)\b|\b(has|have)\s+been\s+(allowed|unblocked|approved|blocked)\b|\byou\s+(can\s+now|now\s+have)\s+(access|use|visit)\b/i.test(
        visibleText
      );
    if (
      hasAppealTools &&
      input.env.pendingAppeal &&
      !appealResolved &&
      !pendingActionCard &&
      claimsAppealDecision &&
      round < MAX_ROUNDS - 1
    ) {
      contents.push({ role: 'model', parts: [{ text: visibleText }] });
      contents.push({
        role: 'user',
        parts: [
          {
            text: useLocalTextTools
              ? `[System Correction] You have NOT executed allow_site or block_site yet, so ${input.env.pendingAppeal.domain} is still blocked. Call allow_site or block_site now using [[TOOL:{"name":"allow_site","args":{"domain":"${input.env.pendingAppeal.domain}"}}]] before confirming.`
              : `[System Correction] You have NOT executed allow_site or block_site yet, so ${input.env.pendingAppeal.domain} is still blocked. Call the allow_site or block_site function tool now before confirming.`,
          },
        ],
      });
      continue;
    }

    latestVisibleText = visibleText;
    break;
  }

  const finalClean = stripInternalDirectives(latestVisibleText).visibleText.trim();
  return {
    text:
      finalClean ||
      (pendingActionCard
        ? 'Please confirm this action using the card below.'
        : executedSummaries.length > 0
        ? 'Done.'
        : "I'm ready to help with your focus session or questions."),
    source: lastSource,
    toolActions: executedSummaries,
    actionCard: pendingActionCard,
    appealResolved,
    fallbackUsed: lastFallbackUsed || undefined,
    fallbackReason: lastFallbackReason,
  };
}

export async function executeConfirmedToolAction(
  pendingTool: { name: string; args: Record<string, any> },
  env: GuardianToolEnv
): Promise<GuardianToolExecutionResult> {
  return guardianToolExecutor.execute(pendingTool.name, pendingTool.args, env, {
    confirmed: true,
  });
}
