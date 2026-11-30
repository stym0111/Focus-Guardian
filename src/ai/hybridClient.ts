import { checkOnDeviceAvailability } from './localModel';
import { evaluateFocusDecision } from './focusDecision';
import type { PageContextInput } from './prompts';
import type { GuardianToolContext } from './tools';
import { runGuardianOrchestratorTurn } from './guardian/orchestrator';
import type { GuardianLiveContextSnapshot } from './guardian/types';
import type {
  AICloudModel,
  AIInferencePreference,
  OnDeviceStatus,
} from './types';
import type { GuardianVerdictCode } from '../types';

export type { AIInferencePreference, AICloudModel, OnDeviceStatus };
export { checkOnDeviceAvailability };

const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-2.5-flash-lite';

export interface ClassificationResult {
  verdict: GuardianVerdictCode;
  source: 'on_device' | 'in_cloud';
  rawText: string;
  valid?: boolean;
  reason?: string;
}

/**
 * AI #1 — Single-character (0 | 1 | 2 | 3) hybrid page classifier via centralized aiService.
 * Uses local Gemini Nano on desktop when available and preferred, seamlessly falling back
 * to cloud Gemini via Firebase AI Logic.
 */
export async function classifyPageHybrid(
  input: PageContextInput,
  inferenceMode: AIInferencePreference = 'prefer_on_device',
  cloudModel: AICloudModel = DEFAULT_CLOUD_MODEL
): Promise<ClassificationResult> {
  const decision = await evaluateFocusDecision(input, { inferenceMode, cloudModel });
  return {
    verdict: decision.verdict,
    source: decision.source,
    rawText: decision.rawText,
    valid: decision.valid,
    reason: decision.reason,
  };
}

export interface StreamSupremeCourtParams {
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  userMessage: string;
  contextSnapshot: GuardianLiveContextSnapshot;
  toolContext: GuardianToolContext;
  inferenceMode?: AIInferencePreference;
  cloudModel?: AICloudModel;
  onTextUpdate: (visibleText: string) => void;
  onToolAction: (actionSummary: string) => void;
}

export interface StreamSupremeCourtResult {
  text: string;
  source: 'on_device' | 'in_cloud';
  toolActions: string[];
}

/**
 * AI #2 compatibility facade delegating to the centralized Guardian AI orchestrator.
 */
export async function streamSupremeCourtChat(
  params: StreamSupremeCourtParams
): Promise<StreamSupremeCourtResult> {
  const res = await runGuardianOrchestratorTurn({
    history: params.history,
    userMessage: params.userMessage,
    mode: params.contextSnapshot.strictMode ? 'strict' : 'balanced',
    inferenceMode: params.inferenceMode,
    cloudModel: params.cloudModel,
    onTextUpdate: params.onTextUpdate,
    onToolAction: params.onToolAction,
    env: {
      sites: params.toolContext.sites,
      focusHistory: params.toolContext.focusHistory,
      settings: params.toolContext.settings,
      guardianSession: params.toolContext.guardianSession,
      updateSettings: params.toolContext.updateSettings,
      onStartGuardianSession: params.toolContext.onStartGuardianSession,
      onEndGuardianSession: params.toolContext.onEndGuardianSession,
      onGrantBreak: params.toolContext.onGrantBreak,
      onOverrideSite: params.toolContext.onOverrideSite,
    },
  });

  return {
    text: res.text,
    source: res.source,
    toolActions: res.toolActions,
  };
}
