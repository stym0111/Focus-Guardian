import {
  CLASSIFIER_STAGE1_SYSTEM_PROMPT,
  CLASSIFIER_SYSTEM_PROMPT,
  GOAL_VALIDATION_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
  buildGoalValidationPrompt,
  type PageContextInput,
} from './prompts';
import { aiService } from './service';
import { isEligibleWebUrl, normalizeGuardianUrl } from '../lib/urlUtils';
import type { AICloudModel, AIGenerateRequest, AIGenerateResult, AIInferencePreference } from './types';
import type { GoalValidationResult, GuardianVerdictCode } from '../types';

export { isEligibleWebUrl, normalizeGuardianUrl };

const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-2.5-flash-lite';

export interface FocusDecisionResult {
  verdict: GuardianVerdictCode;
  source: 'on_device' | 'in_cloud';
  rawText: string;
  valid: boolean;
  needsMoreInfo?: boolean;
  fallbackSafety: boolean;
  reason: string;
  error?: string;
}

const DEFAULT_VERDICT_REASONS: Record<GuardianVerdictCode, string> = {
  0: 'Page aligns with your active focus goal or is a neutral utility.',
  1: 'Mixed-intent page — allowing briefly before re-checking.',
  2: 'This page looks like a detour from your current focus goal. Explain if needed.',
  3: 'This page appears unrelated to your current focus goal.',
};

/**
 * Computes a deterministic FNV-1a fingerprint over normalized title & text excerpt
 * so meaningful content changes on the same URL trigger a fresh AI1 evaluation.
 */
export function computeContentFingerprint(title?: string, snippet?: string): string {
  const normTitle = (title || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
  const normSnippet = (snippet || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 80)
    .join(' ')
    .slice(0, 400);

  const combined = `${normTitle}|${normSnippet}`;
  if (combined === '|') return '';

  let hash = 0x811c9dc5;
  for (let i = 0; i < combined.length; i++) {
    hash ^= combined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fp_${(hash >>> 0).toString(16)}`;
}

/**
 * Parses AI1's verdict (0 | 1 | 2 | 3) or Stage-1 `4` / `NEED_MORE_INFO`.
 * Tolerates trailing rationale, punctuation, markdown, or keyword labels
 * so valid BLOCK (3) / ASK (2) verdicts are never silently discarded.
 * Fails safe to 0 (allow) only on empty or genuinely unparseable output.
 */
export function parseDecisionVerdict(
  rawText: string,
  allowMoreInfo: boolean = false
): {
  verdict: GuardianVerdictCode;
  needsMoreInfo: boolean;
  valid: boolean;
} {
  const cleaned = (rawText || '').trim();
  if (!cleaned) {
    return { verdict: 0, needsMoreInfo: false, valid: false };
  }

  if (allowMoreInfo) {
    if (
      /^[`"'*(\s]*4(?:\b|[^0-9])/.test(cleaned) ||
      /\b(?:NEED_MORE_INFO|MORE_INFO)\b/i.test(cleaned) ||
      /(?:verdict|decision|code)\s*[:=-]\s*4\b/i.test(cleaned)
    ) {
      return { verdict: 0, needsMoreInfo: true, valid: true };
    }
  }

  // Exact single digit match
  if (/^[0-3]$/.test(cleaned)) {
    return { verdict: Number(cleaned) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  // Leading digit with optional markdown/punctuation/rationale (e.g. "3 - Unrelated", "**3**", "3\nReason...")
  const leadingMatch = cleaned.match(/^[`"'*(\s]*([0-3])(?:\b|[^0-9])/);
  if (leadingMatch) {
    return { verdict: Number(leadingMatch[1]) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  // Labeled digit anywhere (e.g. "Decision: 3", "Verdict: 2 (ASK)")
  const labelMatch = cleaned.match(/(?:verdict|decision|code)\s*[:=-]?\s*[`"'*(\s]*([0-3])\b/i);
  if (labelMatch) {
    return { verdict: Number(labelMatch[1]) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  // Keyword fallback if model answered with word instead of digit
  if (/\bBLOCK\b/i.test(cleaned)) {
    return { verdict: 3, needsMoreInfo: false, valid: true };
  }
  if (/\bASK\b/i.test(cleaned)) {
    return { verdict: 2, needsMoreInfo: false, valid: true };
  }
  if (/\bWAIT\b/i.test(cleaned)) {
    return { verdict: 1, needsMoreInfo: false, valid: true };
  }
  if (/\bALLOW\b/i.test(cleaned)) {
    return { verdict: 0, needsMoreInfo: false, valid: true };
  }

  return { verdict: 0, needsMoreInfo: false, valid: false };
}

export type AIGenerateFn = (request: AIGenerateRequest) => Promise<AIGenerateResult>;

/**
 * AI1 Contextual Focus Decision Engine.
 * Strictly routes all inference through centralized `aiService.generate`
 * (preferring on-device Gemini Nano with cloud Gemini fallback via Firebase AI Logic).
 */
export async function evaluateFocusDecision(
  input: PageContextInput,
  options?: {
    inferenceMode?: AIInferencePreference;
    cloudModel?: AICloudModel;
    allowMoreInfo?: boolean;
    generateFn?: AIGenerateFn;
  }
): Promise<FocusDecisionResult> {
  const inferenceMode = options?.inferenceMode || 'prefer_on_device';
  const cloudModel = options?.cloudModel || DEFAULT_CLOUD_MODEL;
  const allowMoreInfo = Boolean(options?.allowMoreInfo);
  const generateFn = options?.generateFn || ((req: AIGenerateRequest) => aiService.generate(req));

  const userPrompt = buildClassifierUserPrompt(input, allowMoreInfo);
  const systemInstruction = allowMoreInfo ? CLASSIFIER_STAGE1_SYSTEM_PROMPT : CLASSIFIER_SYSTEM_PROMPT;

  try {
    const result = await generateFn({
      role: 'focus-decision',
      systemInstruction,
      prompt: userPrompt,
      inferenceMode,
      cloudModel,
      generationConfig: {
        maxOutputTokens: 24,
        temperature: 0.1,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });

    const rawText = (result.text || '').trim();
    const parsed = parseDecisionVerdict(rawText, allowMoreInfo);

    if (!parsed.valid) {
      console.warn(
        `[AI1] Unparseable verdict "${rawText}" (${result.source}/${result.model}); failing safe to ALLOW.`
      );
      return {
        verdict: 0,
        source: result.source,
        rawText,
        valid: false,
        needsMoreInfo: false,
        fallbackSafety: true,
        reason: DEFAULT_VERDICT_REASONS[0],
      };
    }

    if (parsed.needsMoreInfo) {
      return {
        verdict: 0,
        source: result.source,
        rawText,
        valid: true,
        needsMoreInfo: true,
        fallbackSafety: false,
        reason: 'Requesting additional page context before deciding.',
      };
    }

    return {
      verdict: parsed.verdict,
      source: result.source,
      rawText,
      valid: true,
      needsMoreInfo: false,
      fallbackSafety: false,
      reason: DEFAULT_VERDICT_REASONS[parsed.verdict],
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn('[AI1] Evaluation failed, failing safe to ALLOW:', errMsg);
    return {
      verdict: 0,
      source: 'in_cloud',
      rawText: '',
      valid: false,
      needsMoreInfo: false,
      fallbackSafety: true,
      reason: DEFAULT_VERDICT_REASONS[0],
      error: errMsg,
    };
  }
}

function parseGoalValidationResponse(
  rawText: string,
  parsedJson?: unknown
): { valid: boolean; reason?: string } | null {
  const fromObj = (obj: any): { valid: boolean; reason?: string } | null => {
    if (!obj || typeof obj !== 'object' || typeof obj.valid !== 'boolean') return null;
    return {
      valid: obj.valid,
      reason: typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : undefined,
    };
  };

  const direct = fromObj(parsedJson);
  if (direct) return direct;

  const cleaned = (rawText || '').trim();
  if (!cleaned) return null;

  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const objRes = fromObj(parsed);
      if (objRes) return objRes;
    } catch {
      // Ignore malformed JSON
    }
  }

  return null;
}

/**
 * Validates a user's focus goal using AI to catch clear gibberish or non-goals
 * while usually allowing whatever real task the user enters.
 * Fails open gracefully if AI is unavailable, offline, or times out.
 */
export async function validateFocusGoal(
  goal: string,
  options?: {
    inferenceMode?: AIInferencePreference;
    cloudModel?: AICloudModel;
    generateFn?: AIGenerateFn;
  }
): Promise<GoalValidationResult> {
  const trimmed = (goal || '').replace(/\s+/g, ' ').trim();
  if (trimmed.length < 2 || !/[a-zA-Z0-9\p{L}]/u.test(trimmed)) {
    return {
      valid: false,
      reason: 'Please enter a short task or goal (e.g. "Review project PRs").',
    };
  }

  const inferenceMode = options?.inferenceMode || 'prefer_on_device';
  const cloudModel = options?.cloudModel || DEFAULT_CLOUD_MODEL;
  const generateFn = options?.generateFn || ((req: AIGenerateRequest) => aiService.generate(req));

  try {
    const result = await generateFn({
      role: 'goal-validation',
      systemInstruction: GOAL_VALIDATION_SYSTEM_PROMPT,
      prompt: buildGoalValidationPrompt(trimmed),
      responseMode: 'json',
      inferenceMode,
      cloudModel,
      timeoutMs: 2000,
      generationConfig: {
        maxOutputTokens: 96,
        temperature: 0.1,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });

    const parsed = parseGoalValidationResponse(result.text || '', result.parsedJson);
    if (!parsed) {
      return { valid: true, fallbackAllowed: true };
    }
    if (!parsed.valid) {
      return {
        valid: false,
        reason:
          parsed.reason ||
          'That looks like gibberish or not a focus goal. Try something like "Study chapter 4" or "Fix auth bug".',
      };
    }
    return { valid: true };
  } catch (err) {
    console.warn('[AI] Goal validation failed gracefully, allowing goal:', err);
    return { valid: true, fallbackAllowed: true };
  }
}
