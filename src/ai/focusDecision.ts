import {
  CLASSIFIER_STAGE1_SYSTEM_PROMPT,
  CLASSIFIER_SYSTEM_PROMPT,
  GOAL_VALIDATION_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
  buildGoalValidationPrompt,
  type PageContextInput,
} from './prompts';
import { aiService } from './service';
import type { AICloudModel, AIGenerateRequest, AIGenerateResult, AIInferencePreference } from './types';
import type { GoalValidationResult, GuardianVerdictCode } from '../types';

const DEFAULT_CLOUD_MODEL: AICloudModel = 'gemini-2.5-flash-lite';

const MEANINGFUL_QUERY_PARAMS = new Set([
  'v',
  'q',
  'query',
  'search_query',
  'p',
  'id',
  'list',
  'tab',
  'page',
  'article',
  'topic',
  's',
]);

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
 * Checks whether a URL is an eligible public web page where AI1 evaluation and
 * content script overlays are allowed to run.
 */
export function isEligibleWebUrl(urlStr?: string | null): boolean {
  if (!urlStr || typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('about:') ||
    lower.startsWith('edge://') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('view-source:') ||
    lower.startsWith('moz-extension://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:')
  ) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.pathname.includes('/_/chrome/newtab')) {
      return false;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a URL for session decision caching while stripping noisy tracking
 * parameters and retaining content-identifying query params and SPA hash routes.
 */
export function normalizeGuardianUrl(urlStr: string, fallbackDomain: string = ''): string {
  try {
    const parsed = new URL(urlStr);
    const domain = parsed.hostname.replace(/^www\./i, '').toLowerCase() || fallbackDomain.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';

    const keptParams: string[] = [];
    for (const [key, val] of parsed.searchParams.entries()) {
      if (MEANINGFUL_QUERY_PARAMS.has(key.toLowerCase()) && val) {
        keptParams.push(`${key}=${val.slice(0, 80)}`);
      }
    }
    keptParams.sort();

    let hashRoute = '';
    if (parsed.hash && (parsed.hash.startsWith('#/') || parsed.hash.startsWith('#!/'))) {
      const qIdx = parsed.hash.indexOf('?');
      if (qIdx === -1) {
        hashRoute = parsed.hash.slice(0, 100);
      } else {
        const hashPath = parsed.hash.slice(0, qIdx).slice(0, 80);
        const hashParams = new URLSearchParams(parsed.hash.slice(qIdx + 1));
        const keptHashParams: string[] = [];
        for (const [key, val] of hashParams.entries()) {
          if (MEANINGFUL_QUERY_PARAMS.has(key.toLowerCase()) && val) {
            keptHashParams.push(`${key}=${val.slice(0, 60)}`);
          }
        }
        keptHashParams.sort();
        hashRoute = keptHashParams.length > 0 ? `${hashPath}?${keptHashParams.join('&')}` : hashPath;
      }
    }

    const queryPart = keptParams.length > 0 ? `?${keptParams.join('&')}` : '';
    return `${domain}${cleanPath}${queryPart}${hashRoute}`.slice(0, 220);
  } catch {
    return (fallbackDomain || urlStr || 'unknown').toLowerCase().slice(0, 220);
  }
}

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
 * Strictly parses AI1's single-character verdict (0 | 1 | 2 | 3) or Stage-1 `4` / `NEED_MORE_INFO`.
 * Never throws and fails safe to 0 (allow) on malformed/empty output so users
 * are never falsely blocked due to model formatting errors.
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
      /^[`"'*\s]*4(?:[.!`\s"']*)$/.test(cleaned) ||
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

  // Tolerate minor punctuation or markdown wrapping like "`3`" or "3." or "Decision: 2"
  const leadingMatch = cleaned.match(/^[`"'*\s]*([0-3])(?:[.!`\s"']*)$/);
  if (leadingMatch) {
    return { verdict: Number(leadingMatch[1]) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  const labelMatch = cleaned.match(/(?:verdict|decision|code)\s*[:=-]\s*([0-3])\b/i);
  if (labelMatch) {
    return { verdict: Number(labelMatch[1]) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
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
        maxOutputTokens: 16,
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
      timeoutMs: 6500,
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
