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
  shouldIncludeSessionSnapshot,
} from './promptManager';
import type {
  GuardianConfirmationDescriptor,
  GuardianHistoryTurn,
  GuardianOrchestratorTurnInput,
  GuardianOrchestratorTurnOutput,
  GuardianToolEnv,
  GuardianToolExecutionResult,
} from './types';

const MAX_CLOUD_CONVERSATION_TOKEN_BUDGET = 6_000;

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
  search_settings: 'Searching settings…',
  explain_setting: 'Checking setting details…',
  render_setting_widget: 'Loading setting control…',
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
    const doubleIdx = fullText.indexOf(TOOL_MARKER_PREFIX, i);
    const singleIdx = fullText.indexOf('[TOOL:', i);
    let markerIdx = -1;
    let markerLen = 0;
    if (doubleIdx !== -1 && (singleIdx === -1 || doubleIdx <= singleIdx)) {
      markerIdx = doubleIdx;
      markerLen = TOOL_MARKER_PREFIX.length;
    } else if (singleIdx !== -1) {
      markerIdx = singleIdx;
      markerLen = '[TOOL:'.length;
    }

    if (markerIdx === -1) {
      result += fullText.slice(i);
      break;
    }

    result += fullText.slice(i, markerIdx);
    const jsonStart = markerIdx + markerLen;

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
      const closeDouble = fullText.indexOf(']]', markerIdx);
      const closeSingle = fullText.indexOf(']', markerIdx + markerLen);
      if (closeDouble !== -1) {
        i = closeDouble + 2;
      } else if (closeSingle !== -1) {
        i = closeSingle + 1;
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

    // Look for closing ']]' or single ']'
    let afterJson = jsonEnd + 1;
    while (afterJson < fullText.length && /\s/.test(fullText[afterJson])) {
      afterJson++;
    }

    const nextTwo = fullText.slice(afterJson, afterJson + 2);
    const nextOne = fullText[afterJson];
    if (nextTwo === ']]' || nextOne === ']') {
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
      i = afterJson + (nextTwo === ']]' ? 2 : 1);
    } else if (afterJson >= fullText.length) {
      // Streaming right before closing ']' / ']]' arrives
      i = fullText.length;
      break;
    } else {
      hadMalformedDirective = true;
      i = jsonEnd + 1;
    }
  }

  // Strip leaked pseudo-tool blocks (e.g. "tool_code", "[[TOOL_9029]]", "tool_name: ...")
  const pseudoToolPatterns = [
    /\n*```(?:tool_code|tool|json)?[\s\S]*?(?:tool_name|TOOL_\d+|delete_app_data|render_setting_widget|update_settings|search_settings)[\s\S]*?(?:```|$)/gi,
    /\n*(?:^|\s)tool_code\b[\s\S]*$/gi,
    /\n*\[\[TOOL_?\d*\]\][\s\S]*$/gi,
    /\n*tool_name:\s*[^\n]+(?:\naction:\s*[^\n]+)?[\s\S]*$/gi,
  ];
  for (const re of pseudoToolPatterns) {
    const stripped = result.replace(re, '');
    if (stripped !== result) {
      hadMalformedDirective = true;
      result = stripped;
    }
  }

  // Strip any partial prefix of `[[TOOL:` or `[TOOL:` or `tool_code` at the very end of the visible text while streaming
  for (const prefix of [TOOL_MARKER_PREFIX, '[TOOL:', 'tool_code']) {
    let matched = false;
    for (let len = prefix.length - 1; len >= 1; len--) {
      const partial = prefix.slice(0, len);
      if (result.endsWith(partial)) {
        result = result.slice(0, result.length - len);
        matched = true;
        break;
      }
    }
    if (matched) break;
  }

  return {
    visibleText: result.replace(/^\s+/, '').replace(/\s+$/, ''),
    toolDirectives,
    hadMalformedDirective,
  };
}

function extractBareJsonToolDirectives(
  text: string,
  allowedToolNames: Set<string>
): ExtractedDirective[] {
  const directives: ExtractedDirective[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let pos = i; pos < text.length; pos++) {
      const ch = text[pos];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = pos;
          break;
        }
      }
    }
    if (end === -1) break;
    const candidateStr = text.slice(i, end + 1);
    try {
      const parsed = JSON.parse(candidateStr);
      if (
        parsed &&
        typeof parsed.name === 'string' &&
        allowedToolNames.has(parsed.name)
      ) {
        directives.push({
          name: parsed.name,
          args: parsed.args && typeof parsed.args === 'object' ? parsed.args : {},
        });
        i = end;
      }
    } catch {
      // Not valid JSON; continue scanning
    }
  }
  return directives;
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

function formatHistoryTurnText(msg: GuardianHistoryTurn): string {
  const base = msg.text.trim();
  if (msg.role !== 'assistant' || !msg.toolActions?.length) {
    return base;
  }
  const actionsText = msg.toolActions.join('; ').slice(0, 160);
  return base ? `${base}\n[Tools run: ${actionsText}]` : `[Tools run: ${actionsText}]`;
}

function buildConversationContents(params: {
  history: GuardianHistoryTurn[];
  rollingSummary?: string;
  userMessage: string;
  maxTokenBudget?: number;
}): Content[] {
  const userTurnText = params.userMessage;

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
      const turnText = formatHistoryTurnText(msg);
      if (!turnText) continue;
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turnText }],
      });
    }
    contents.push(currentUserTurn);
    return normalizeConversationTurnOrder(contents);
  }

  let usedTokens = estimateOnDeviceTokens(userTurnText) + 4;
  let summaryPrefix: Content[] = [];
  if (params.rollingSummary && params.rollingSummary.trim()) {
    const summaryText = `[Earlier conversation summary]\n${params.rollingSummary.trim()}`;
    const summaryTokens = estimateOnDeviceTokens(summaryText) + 12;
    const remainingAfterUser = Math.max(0, params.maxTokenBudget - usedTokens);
    // Reserve budget for the rolling summary up front so recent turns don't crowd it out
    if (summaryTokens <= Math.max(220, Math.floor(remainingAfterUser * 0.5))) {
      usedTokens += summaryTokens;
      summaryPrefix = [
        { role: 'user', parts: [{ text: summaryText }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
      ];
    }
  }

  const keptHistory: Content[] = [];
  for (let i = params.history.length - 1; i >= 0; i--) {
    const msg = params.history[i];
    const turnText = formatHistoryTurnText(msg);
    if (!turnText) continue;
    const msgTokens = estimateOnDeviceTokens(turnText) + 4;
    if (usedTokens + msgTokens > params.maxTokenBudget) {
      break;
    }
    usedTokens += msgTokens;
    keptHistory.unshift({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turnText }],
    });
  }

  return normalizeConversationTurnOrder([...summaryPrefix, ...keptHistory, currentUserTurn]);
}

/**
 * Ensures `contents` starts with a `user` turn and alternates `user` / `model`
 * so Cloud Gemini 3.x/4.x models never reject appeal threads or gap-filtered histories.
 */
function normalizeConversationTurnOrder(contents: Content[]): Content[] {
  if (contents.length === 0) return contents;
  const merged: Content[] = [];
  for (const item of contents) {
    if (!item.parts || item.parts.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.role === item.role) {
      merged[merged.length - 1] = {
        role: prev.role,
        parts: [...prev.parts, ...item.parts],
      };
    } else {
      merged.push(item);
    }
  }
  if (merged[0]?.role === 'model') {
    merged.unshift({ role: 'user', parts: [{ text: 'Continue.' }] });
  }
  return merged;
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

  const snapshot = createLiveSnapshotFromEnv(input.env, input.mode, input.attachment);
  const selectedTools = guardianToolRegistry
    .selectToolsForIntents(intents)
    .filter((t) => !(t.name === 'get_pending_appeal_context' && snapshot.pendingAppeal));
  const declarations = selectedTools.map((t) => t.declaration);
  const hasTools = selectedTools.length > 0;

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

  // Pre-ground local Nano turns for settings intents with exact live search_settings data
  // so small on-device models never guess values (e.g. Light vs Dark) or miss setting IDs.
  let preFetchedSettingsBlock = '';
  let preFetchedTopIds: string[] = [];
  let preFetchedTopBehavior: string | undefined;
  let hasPreFetchedSettings = false;

  if (intents.has('settings')) {
    const trimmedMsg = input.userMessage.trim();
    const isShortFollowUp =
      trimmedMsg.length <= 40 ||
      /^(yes|yeah|yup|ok|okay|sure|confirm|proceed|go ahead|do it|light|dark|system|on|off|flash|lite|hydrogen)\b/i.test(
        trimmedMsg
      );
    const lastUserHistoryMsg = [...input.history]
      .reverse()
      .find((m) => m.role === 'user')?.text;
    const searchQuery =
      isShortFollowUp && lastUserHistoryMsg
        ? `${lastUserHistoryMsg} ${trimmedMsg}`
        : trimmedMsg;

    const preSearch = await guardianToolExecutor
      .execute('search_settings', { query: searchQuery }, input.env)
      .catch(() => null);
    const matches = Array.isArray(preSearch?.data?.matches) ? preSearch!.data.matches : [];
    if (matches.length > 0) {
      hasPreFetchedSettings = true;
      preFetchedTopIds = matches.slice(0, 3).map((m: any) => String(m.id));
      preFetchedTopBehavior = String(matches[0]?.executionBehavior || '');
      if (matches.length > 8) {
        const autoList = matches
          .filter((m: any) => m.aiPolicy !== 'user_only')
          .map((m: any) => {
            const cur =
              typeof m.currentValue === 'string' ? m.currentValue : JSON.stringify(m.currentValue);
            return `${m.title} (${m.id}: ${cur}${m.aiPolicy === 'turn_off_only' ? ', off-only' : ''})`;
          });
        const userControlList = matches
          .filter((m: any) => m.aiPolicy === 'user_only')
          .map((m: any) => `${m.title} (${m.id})`);
        preFetchedSettingsBlock =
          `[Live Settings Summary — never reveal IDs]\n` +
          `[auto-change]: ${autoList.join('; ')}\n` +
          `[show-control-for-user]: ${userControlList.join('; ')}`;
      } else {
        const topMatches = matches.slice(0, 5);
        const lines = topMatches.map((m: any) => {
          const cur =
            typeof m.currentValue === 'string' ? m.currentValue : JSON.stringify(m.currentValue);
          if (m.aiPolicy === 'user_only') {
            return `- id="${m.id}" ("${m.title}"): current=${cur} | [show-control-for-user]`;
          }
          const tag =
            m.aiPolicy === 'direct' ? '[auto-change]' : '[auto-off; show-control-to-turn-on]';
          return `- id="${m.id}" ("${m.title}"): current=${cur} | options=${m.allowedValues} | ${tag}`;
        });
        preFetchedSettingsBlock = `[Live Settings — never reveal IDs]\n${lines.join('\n')}`;
      }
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

    // Keep systemInstruction static per intent/toolset so Nano's base-session KV cache
    // and Cloud modelCache hit across turns; attach volatile live state to the current turn.
    const systemInstruction = buildGuardianSystemPrompt({
      intents,
      selectedTools,
      snapshot,
      includeLocalToolDirectiveSyntax: useLocalTextTools,
      includeLiveSnapshot: false,
    });

    const contextParts: string[] = [];
    if (shouldIncludeSessionSnapshot(intents, snapshot)) {
      contextParts.push(buildGuardianContextBlock(snapshot, intents));
      if (!snapshot.goal && input.pinnedGoal?.trim()) {
        contextParts.push(`Pinned thread goal: "${input.pinnedGoal.trim().slice(0, 120)}"`);
      }
    }
    if (preFetchedSettingsBlock) {
      contextParts.push(preFetchedSettingsBlock);
    }
    const effectiveUserMessage =
      contextParts.length > 0
        ? `${contextParts.join('\n\n')}\n\nUser: ${input.userMessage}`
        : input.userMessage;

    const targetsOnDevice =
      effectiveInferenceMode === 'only_on_device' ||
      effectiveInferenceMode === 'prefer_on_device';
    const sysTokens = estimateOnDeviceTokens(systemInstruction);
    const maxTokenBudget = targetsOnDevice
      ? Math.max(512, DEFAULT_ON_DEVICE_INPUT_TOKEN_BUDGET - sysTokens - 256)
      : Math.max(1_500, MAX_CLOUD_CONVERSATION_TOKEN_BUDGET - sysTokens);

    const contents = buildConversationContents({
      history: input.history,
      rollingSummary: input.rollingSummary,
      userMessage: effectiveUserMessage,
      maxTokenBudget,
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
  const executedToolNames = new Set<string>();
  const seenCalls = new Set<string>();
  let latestVisibleText = '';
  let lastSource: 'on_device' | 'in_cloud' = 'in_cloud';
  let pendingActionCard: GuardianActionCard | undefined;
  const renderedSettingIds: string[] = [];
  let appealResolved: 'allowed' | 'blocked' | undefined;
  let didSettingsCloudFallback = false;

  const MAX_ROUNDS = 4;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (input.signal?.aborted) {
      return {
        text: latestVisibleText.trim(),
        source: lastSource,
        toolActions: executedSummaries,
        actionCard: pendingActionCard,
        settingWidgets: renderedSettingIds.length > 0 ? renderedSettingIds : undefined,
        aborted: true,
        appealResolved,
      };
    }

    const suppressRound0LocalStream =
      useLocalTextTools && hasTools && round === 0 && intents.has('settings');

    let streamResult: AIGenerateResult<unknown>;
    try {
      streamResult = await streamFn(
        {
          role: 'guardian-chat',
          systemInstruction,
          contents,
          ...(useNativeCloudTools ? { tools: declarations } : {}),
          inferenceMode: effectiveInferenceMode,
          ...(useLocalTextTools && allowToolRouteFallback
            ? {
                firstChunkTimeoutMs: aiService.getAdaptiveOnDeviceTimeoutMs(
                  'guardian-chat',
                  systemInstruction
                ),
              }
            : {}),
          cloudModel,
          signal: input.signal,
        },
        {
          onChunk: (_delta, accumulated) => {
            if (input.signal?.aborted) return;
            if (suppressRound0LocalStream) return;
            const { visibleText, toolDirectives } = stripInternalDirectives(accumulated);
            if (
              toolDirectives.length > 0 ||
              accumulated.includes(TOOL_MARKER_PREFIX) ||
              accumulated.includes('[TOOL:') ||
              accumulated.includes('tool_code') ||
              accumulated.includes('tool_name:') ||
              (useLocalTextTools && /\{\s*"name"\s*:/.test(accumulated))
            ) {
              return;
            }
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
          settingWidgets: renderedSettingIds.length > 0 ? renderedSettingIds : undefined,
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

      if (didSettingsCloudFallback) {
        return {
          text: 'I could not complete that setting action automatically on this turn. Try naming the setting and desired value (for example, "switch theme to light"), or open the Settings page.',
          source: 'on_device',
          toolActions: executedSummaries,
          actionCard: pendingActionCard,
          settingWidgets: renderedSettingIds.length > 0 ? renderedSettingIds : undefined,
          appealResolved,
          fallbackUsed: lastFallbackUsed || undefined,
          fallbackReason: lastFallbackReason,
        };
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
      if (execRes.ok) {
        executedToolNames.add(execRes.tool);
      }
      input.onToolAction?.(execRes.summary);
      if (execRes.requiresConfirmation && execRes.confirmationAction && !pendingActionCard) {
        pendingActionCard = toActionCard(execRes.confirmationAction);
      }
      if (Array.isArray(execRes.renderSettingIds)) {
        for (const id of execRes.renderSettingIds) {
          if (id && !renderedSettingIds.includes(id)) {
            renderedSettingIds.push(id);
          }
        }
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
        settingWidgets: renderedSettingIds.length > 0 ? renderedSettingIds : undefined,
        appealResolved,
        fallbackUsed: lastFallbackUsed || undefined,
        fallbackReason: lastFallbackReason,
      };
    }

    if (nativeCalls.length > 0) {
      const rawModelParts: Part[] = aggregated?.candidates?.[0]?.content?.parts || [];
      const modelParts: Part[] =
        rawModelParts.length > 0
          ? rawModelParts
          : nativeCalls.map((call) => ({ functionCall: call }));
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
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: execRes.data,
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
      if (latestVisibleText) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
      }
      if (!executedAnyNew && round >= MAX_ROUNDS - 1) break;
      continue;
    }

    // 2. Check structured [[TOOL:{...}]] directives (on-device Nano / fallback)
    const { visibleText, toolDirectives: parsedDirectives, hadMalformedDirective } =
      stripInternalDirectives(streamResult.text);
    const toolDirectives = [...parsedDirectives];

    // Rescue bare JSON tool call if Nano omitted the [[TOOL:...]] wrapper
    if (toolDirectives.length === 0 && useLocalTextTools) {
      const allowedNames = new Set(selectedTools.map((t) => t.name));
      toolDirectives.push(...extractBareJsonToolDirectives(visibleText, allowedNames));
    }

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

      if (latestVisibleText) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
      }
      contents.push({
        role: 'model',
        parts: [{ text: 'Executed tool calls.' }],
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

    // Recover if model emitted malformed/leaked pseudo-tool syntax (with or without prose)
    if (hadMalformedDirective) {
      if (round < MAX_ROUNDS - 1) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
        contents.push({ role: 'model', parts: [{ text: 'Invalid tool call format.' }] });
        contents.push({
          role: 'user',
          parts: [
            {
              text: hasTools
                ? preFetchedTopIds[0]
                  ? `[System Correction] Invalid tool syntax (do NOT print tool_code or [[TOOL_...]]). Use ONLY exact JSON format: [[TOOL:{"name":"render_setting_widget","args":{"settingIds":["${preFetchedTopIds[0]}"]}}]] or [[TOOL:{"name":"update_settings","args":{"settingId":"${preFetchedTopIds[0]}","value":"..."}}]].`
                  : '[System Correction] Invalid tool syntax (do NOT print tool_code or [[TOOL_...]]). Output ONLY exact format [[TOOL:{"name":"tool_name","args":{}}]].'
                : '[System Correction] Do NOT output tool_code, [[TOOL_...]], or internal tool syntax. Reply cleanly in plain human language.',
            },
          ],
        });
        continue;
      }
      if (!visibleText.trim() || /\b(initiated|process|deleting|wait a moment)\b/i.test(visibleText)) {
        latestVisibleText =
          'I could not run that action automatically. Please open Settings to manage this directly.';
        input.onTextUpdate?.(latestVisibleText);
        break;
      }
    }

    // Enforce real tool execution if model claims starting/ending/extending a focus session without running focus tools
    const hasFocusTools = selectedTools.some(
      (t) =>
        t.name === 'start_focus_session' ||
        t.name === 'end_focus_session' ||
        t.name === 'extend_focus_session' ||
        t.name === 'update_focus_goal'
    );
    const ranFocusMutation =
      executedToolNames.has('start_focus_session') ||
      executedToolNames.has('end_focus_session') ||
      executedToolNames.has('extend_focus_session') ||
      executedToolNames.has('update_focus_goal');
    const claimsFocusAction =
      !ranFocusMutation &&
      !pendingActionCard &&
      /\b(i['’]?ve|i have|we['’]?ve|now|successfully)\s+(started|begun|ended|stopped|extended|updated)\b.*\b(focus|session|sprint|timer|goal)\b|\b(focus\s+session|timer)\s+(?:is\s+now\s+|has\s+been\s+)?(?:started|active|running|ended|stopped|extended)\b/i.test(
        visibleText
      );
    if (hasFocusTools && claimsFocusAction) {
      if (round < MAX_ROUNDS - 1) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
        contents.push({ role: 'model', parts: [{ text: visibleText }] });
        contents.push({
          role: 'user',
          parts: [
            {
              text: useLocalTextTools
                ? '[System Correction] You have NOT executed start_focus_session / end_focus_session / extend_focus_session yet, so nothing changed! Output ONLY [[TOOL:{"name":"start_focus_session","args":{"goal":"...","durationMinutes":25}}]] (or the matching focus tool) right now.'
                : '[System Correction] You have NOT executed the focus session tool yet, so nothing changed! Call start_focus_session / end_focus_session / extend_focus_session right now before replying.',
            },
          ],
        });
        continue;
      }
      latestVisibleText =
        'I could not start or update that focus session automatically. Try specifying your goal and minutes clearly, or start it from Deep Work.';
      input.onTextUpdate?.(latestVisibleText);
      break;
    }
    // Enforce real tool execution if model claims allowing/unblocking/blocking a site (with or without pendingAppeal)
    const hasSiteAccessTools = selectedTools.some(
      (t) => t.name === 'allow_site' || t.name === 'block_site' || t.name === 'manage_site_rule'
    );
    const ranSiteAccessMutation =
      executedToolNames.has('allow_site') ||
      executedToolNames.has('block_site') ||
      executedToolNames.has('manage_site_rule');
    const claimsSiteDecision =
      !ranSiteAccessMutation &&
      !pendingActionCard &&
      /\b(i['’]?ve|i have|we['’]?ve|now|successfully)\s+(allowed|unblocked|granted|permitted|approved|blocked|removed\s+(?:the\s+)?block)\b|\b(has|have|was)\s+been\s+(allowed|unblocked|approved|blocked|removed)\b|\b(?:is|are)\s+now\s+(allowed|unblocked|blocked)\b|\bi\s+will\s+(unblock|allow|block)\b|\byou\s+(can\s+now|now\s+have)\s+(access|use|visit)\b/i.test(
        visibleText
      );
    if (hasSiteAccessTools && claimsSiteDecision) {
      if (round < MAX_ROUNDS - 1) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
        contents.push({ role: 'model', parts: [{ text: visibleText }] });
        const fallbackDomain = input.env.pendingAppeal?.domain;
        contents.push({
          role: 'user',
          parts: [
            {
              text: useLocalTextTools
                ? fallbackDomain
                  ? `[System Correction] You have NOT executed allow_site or block_site yet, so ${fallbackDomain} is still blocked. Output ONLY [[TOOL:{"name":"allow_site","args":{"domain":"${fallbackDomain}"}}]] right now.`
                  : '[System Correction] You have NOT executed allow_site, block_site, or manage_site_rule yet, so the site is still blocked! Output ONLY [[TOOL:{"name":"allow_site","args":{"domain":"example.com"}}]] or [[TOOL:{"name":"manage_site_rule","args":{"operation":"unblock","target":"example.com"}}]] right now.'
                : fallbackDomain
                ? `[System Correction] You have NOT executed allow_site or block_site yet, so ${fallbackDomain} is still blocked. Call allow_site or block_site now before confirming.`
                : '[System Correction] You have NOT executed allow_site, block_site, or manage_site_rule yet! Call the appropriate tool now before claiming the site is allowed or unblocked.',
            },
          ],
        });
        continue;
      }
      latestVisibleText =
        'I could not update that site block automatically on this turn. Please provide the site domain (for example, youtube.com) so I can update it.';
      input.onTextUpdate?.(latestVisibleText);
      break;
    }
    const hasSettingsTools = selectedTools.some(
      (t) =>
        t.name === 'search_settings' ||
        t.name === 'update_settings' ||
        t.name === 'render_setting_widget'
    );
    const ranSettingsMutation =
      executedToolNames.has('update_settings') || executedToolNames.has('render_setting_widget');
    const hasRawHtmlMarkup =
      /<\/?(?:button|input|select|textarea|div|form|label|table|thead|tbody|tr|td|th|span|ul|ol|li|p|a|br|hr|h[1-6])\b[^>]*>/i.test(
        visibleText
      );
    const hasFakeWidgetClaim =
      renderedSettingIds.length === 0 &&
      /\b(rendering|rendered|showing|showed|displaying|displayed|opening|opened|settings?\s+widget|interactive\s+widget|click(?:ing)?\s+(?:the|that|this)?\s*widget|available\s+in\s+(?:the\s+)?(?:settings\s+)?widget|use\s+the\s+(?:widget|toggle|slider|dropdown|button)\b)/i.test(
        visibleText
      );
    const hasAsksForSettingIdOrJargon =
      /\b(?:specific\s+)?setting\s*id\b|\brender_setting_widget\b|\bupdate_settings\b/i.test(
        visibleText
      );
    const hasFalseRefusalOrClarify =
      !ranSettingsMutation &&
      renderedSettingIds.length === 0 &&
      (/\b(cannot\s+change|can['’]?t\s+change|unable\s+to\s+change|not\s+available|functionality\s+is\s+not\s+available|don['’]?t\s+have\s+access|not\s+possible\s+to\s+change)\b/i.test(
        visibleText
      ) ||
        /\b(need\s+to\s+clarify|specific\s+site\s+in\s+incognito|enable\s+incognito\s+mode\s+itself)\b/i.test(
          visibleText
        ));
    const claimsSettingAction =
      !executedToolNames.has('update_settings') &&
      (/\b(i['’]?ve|i have|we['’]?ve|now|successfully)\s+(updated|changed|enabled|disabled|turned\s+(?:on|off)|switched|set|toggled|rendered|shown|opened|initiated|deleted|erased|wiped|reset|cleared)\b/i.test(
        visibleText
      ) ||
        /\bi\s+(?:will\s+not|won['’]?t)\s+play\b.*\b(white\s*noise|sound|audio|soundscape)\b/i.test(
          visibleText
        ) ||
        /\b(?:theme|strict\s*mode|stay\s*in\s*control|safe\s*search|grayscale|notifications|language|sound|white\s*noise|voice|timer|break|wake\s*hour|sleep\s*hour|model|app\s*data)\s+(?:has\s+been|was|is\s+now)\s+(?:updated|changed|enabled|disabled|turned\s+(?:on|off)|switched|set|deleted|erased|wiped|reset|cleared)\b/i.test(
          visibleText
        ));
    const asksNeedlessConfirmForWidget =
      !ranSettingsMutation &&
      renderedSettingIds.length === 0 &&
      preFetchedTopBehavior === 'EXTENSION_WILL_RENDER_WIDGET' &&
      /\b(are\s+you\s+sure\s+you\s+want\s+to\s+proceed|confirm\s+if\s+you\s+want\s+to\s+(?:delete|reset|proceed)|would\s+you\s+like\s+to\s+see\s+(?:a\s+|the\s+)?(?:widget|control|selector))\b/i.test(
        visibleText
      );
    const claimsUnfetchedSettingValues =
      !executedToolNames.has('search_settings') &&
      !executedToolNames.has('get_settings') &&
      !hasPreFetchedSettings &&
      /\b(theme\s*(?::|is)\s*(?:light|dark|system)|strict\s*mode\s*(?::|is)\s*(?:on|off)|stay\s*in\s*control\s*(?::|is)\s*(?:on|off))\b/i.test(
        visibleText
      );

    if (
      hasSettingsTools &&
      (hasRawHtmlMarkup ||
        hasFakeWidgetClaim ||
        hasAsksForSettingIdOrJargon ||
        hasFalseRefusalOrClarify ||
        claimsSettingAction ||
        asksNeedlessConfirmForWidget ||
        claimsUnfetchedSettingValues)
    ) {
      const suggestedId = preFetchedTopIds[0] || 'appearance-theme';
      if (round < MAX_ROUNDS - 1) {
        latestVisibleText = '';
        input.onTextUpdate?.('');
        contents.push({ role: 'model', parts: [{ text: visibleText }] });
        contents.push({
          role: 'user',
          parts: [
            {
              text: hasRawHtmlMarkup
                ? useLocalTextTools
                  ? `[System Correction] NEVER output HTML tags. Output ONLY [[TOOL:{"name":"render_setting_widget","args":{"settingIds":["${suggestedId}"]}}]].`
                  : `[System Correction] NEVER output HTML tags. Call render_setting_widget({ settingIds: ["${suggestedId}"] }).`
                : hasFakeWidgetClaim ||
                  hasFalseRefusalOrClarify ||
                  asksNeedlessConfirmForWidget ||
                  hasAsksForSettingIdOrJargon
                ? useLocalTextTools
                  ? `[System Correction] Never ask the user for a setting ID or ask if they want a control—show it immediately using [[TOOL:{"name":"render_setting_widget","args":{"settingIds":["${suggestedId}"]}}]] (or update directly with update_settings if auto-change). Speak naturally without saying "widget" or "setting ID".`
                  : `[System Correction] Never ask the user for a setting ID or ask if they want a control—call render_setting_widget({ settingIds: ["${suggestedId}"] }) or update_settings right now. Speak naturally without saying "widget" or "setting ID".`
                : useLocalTextTools
                ? `[System Correction] You did NOT call update_settings or search_settings yet! Output ONLY [[TOOL:{"name":"update_settings","args":{"settingId":"${suggestedId}","value":"..."}}]] or [[TOOL:{"name":"search_settings","args":{"query":"${input.userMessage.replace(/"/g, '')}"}}]] before confirming.`
                : '[System Correction] You did NOT call update_settings or search_settings yet! Call the tool first before claiming the change or stating values.',
            },
          ],
        });
        continue;
      }

      // If prefer_on_device failed to invoke tools on local Nano, try Cloud Gemini once if available
      if (toolRoute === 'on_device' && allowToolRouteFallback && !deps?.streamFn && input.env.user) {
        allowToolRouteFallback = false;
        didSettingsCloudFallback = true;
        toolRoute = 'in_cloud';
        lastFallbackUsed = true;
        lastFallbackReason = 'On-device model could not execute settings tool; routed to cloud';
        turnSetup = buildTurnSetup('in_cloud');
        ({
          useLocalTextTools,
          useNativeCloudTools,
          effectiveInferenceMode,
          systemInstruction,
          contents,
        } = turnSetup);
        latestVisibleText = '';
        input.onTextUpdate?.('');
        round = -1;
        continue;
      }

      // Last round safety net: never return raw HTML, fake widget claims, or false refusals
      latestVisibleText =
        'I could not complete that setting change automatically on this turn. Try naming the setting and desired value (for example, "switch theme to light"), or open the Settings page.';
      input.onTextUpdate?.(latestVisibleText);
      break;
    }

    if (suppressRound0LocalStream && visibleText) {
      input.onTextUpdate?.(visibleText);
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
        : renderedSettingIds.length > 0
        ? 'You can adjust this setting directly below:'
        : executedSummaries.length > 0
        ? 'Done.'
        : "I'm ready to help with your focus session or questions."),
    source: lastSource,
    toolActions: executedSummaries,
    actionCard: pendingActionCard,
    settingWidgets: renderedSettingIds.length > 0 ? renderedSettingIds : undefined,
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
