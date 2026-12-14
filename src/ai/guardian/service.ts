import type { GuardianAppealContext } from '../../types';
import { aiService } from '../service';
import { normalizeInferencePreference } from '../config';
import { buildModelConversationWindow } from './contextManager';
import { buildGuardianSystemPrompt, CORE_GENERAL_PROMPT } from './promptManager';
import { guardianToolRegistry } from './toolRegistry';
import {
  executeConfirmedToolAction,
  runGuardianOrchestratorTurn,
  type AIStreamFn,
} from './orchestrator';
import type {
  GuardianOrchestratorTurnOutput,
  GuardianToolEnv,
  GuardianToolExecutionResult,
} from './types';
import type { ChatMessage, ContextAttachment, GuardianMode } from '../../components/guardian/types';
import type { AICloudModel, AIInferencePreference } from '../types';

export interface SendGuardianMessageParams {
  messagesBeforeTurn: ChatMessage[];
  rollingSummary?: string;
  rollingSummaryCursorId?: string;
  pinnedGoal?: string;
  userMessage: string;
  mode: GuardianMode;
  attachment?: ContextAttachment;
  env: GuardianToolEnv;
  inferenceMode?: AIInferencePreference;
  cloudModel?: AICloudModel;
  signal?: AbortSignal;
  onTextUpdate?: (visibleText: string) => void;
  onToolAction?: (summary: string) => void;
  onToolStatus?: (statusText: string) => void;
}

export interface SendGuardianMessageResult extends GuardianOrchestratorTurnOutput {
  nextRollingSummary?: string;
  nextRollingSummaryCursorId?: string;
}

export const guardianAIService = {
  async sendMessageStream(
    params: SendGuardianMessageParams,
    deps?: { streamFn?: AIStreamFn }
  ): Promise<SendGuardianMessageResult> {
    const { recentHistory, rollingSummary, nextRollingSummaryCursorId } =
      buildModelConversationWindow(
        params.messagesBeforeTurn,
        params.rollingSummary,
        undefined,
        params.rollingSummaryCursorId
      );

    const output = await runGuardianOrchestratorTurn(
      {
        history: recentHistory,
        rollingSummary,
        pinnedGoal: params.pinnedGoal,
        userMessage: params.userMessage,
        mode: params.mode,
        attachment: params.attachment,
        env: params.env,
        inferenceMode: params.inferenceMode,
        cloudModel: params.cloudModel,
        signal: params.signal,
        onTextUpdate: params.onTextUpdate,
        onToolAction: params.onToolAction,
        onToolStatus: params.onToolStatus,
      },
      deps
    );

    return {
      ...output,
      nextRollingSummary: rollingSummary,
      nextRollingSummaryCursorId,
    };
  },

  async confirmPendingAction(
    pendingTool: { name: string; args: Record<string, any> },
    env: GuardianToolEnv
  ): Promise<GuardianToolExecutionResult> {
    return executeConfirmedToolAction(pendingTool, env);
  },

  async prewarmGeneralSession(
    inferenceMode: AIInferencePreference = 'prefer_on_device'
  ): Promise<boolean> {
    const normalized = normalizeInferencePreference(inferenceMode);
    if (normalized !== 'prefer_on_device' && normalized !== 'only_on_device') {
      return false;
    }
    return aiService.prewarmRole('guardian-chat', CORE_GENERAL_PROMPT).catch(() => false);
  },

  async prewarmAppealSession(
    inferenceMode: AIInferencePreference = 'prefer_on_device'
  ): Promise<boolean> {
    const normalized = normalizeInferencePreference(inferenceMode);
    if (normalized !== 'prefer_on_device' && normalized !== 'only_on_device') {
      return false;
    }
    const intents = new Set<'general' | 'appeal'>(['general', 'appeal']);
    const appealSystemPrompt = buildGuardianSystemPrompt({
      intents,
      selectedTools: guardianToolRegistry.selectToolsForIntents(intents),
      includeLocalToolDirectiveSyntax: true,
      includeLiveSnapshot: false,
    });
    return aiService.prewarmRole('guardian-chat', appealSystemPrompt).catch(() => false);
  },

  formatAppealPromptMessage(appeal: GuardianAppealContext): string {
    const titlePart = appeal.title ? ` (“${appeal.title.slice(0, 70)}”)` : '';
    const goalPart = appeal.goal ? ` while your focus goal is **${appeal.goal}**` : '';
    const reasonHint = appeal.reason ? `\n\nFlagged context: ${appeal.reason}` : '';
    if (appeal.autoTriggered) {
      return `I paused **${appeal.domain}**${titlePart}${goalPart} because it looks uncertain whether it supports your goal.${reasonHint}\n\nTell me briefly why you need this page right now (and for how long)—I'll review and either allow it or keep it blocked.`;
    }
    return `You paused on **${appeal.domain}**${titlePart}${goalPart}.${reasonHint}\n\nTell me briefly what you need this page for and roughly how long you need it—I will review and either allow it or keep it blocked.`;
  },
};
