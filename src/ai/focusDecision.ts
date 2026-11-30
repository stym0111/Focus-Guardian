import {
  CLASSIFIER_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
  type PageContextInput,
} from './prompts';
import { aiService } from './service';
import type { AICloudModel, AIGenerateRequest, AIGenerateResult, AIInferencePreference } from './types';
import type { GuardianVerdictCode } from '../types';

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
 * Strictly parses AI1's single-character verdict (0 | 1 | 2 | 3).
 * Never throws and fails safe to 0 (allow) on malformed/empty output so users
 * are never falsely blocked due to model formatting errors.
 */
export function parseDecisionVerdict(rawText: string): {
  verdict: GuardianVerdictCode;
  valid: boolean;
} {
  const cleaned = (rawText || '').trim();
  if (!cleaned) {
    return { verdict: 0, valid: false };
  }

  // Exact single digit match
  if (/^[0-3]$/.test(cleaned)) {
    return { verdict: Number(cleaned) as GuardianVerdictCode, valid: true };
  }

  // Tolerate minor punctuation or markdown wrapping like "`3`" or "3." or "Decision: 2"
  const leadingMatch = cleaned.match(/^[`"'*\s]*([0-3])(?:[.!`\s"']*)$/);
  if (leadingMatch) {
    return { verdict: Number(leadingMatch[1]) as GuardianVerdictCode, valid: true };
  }

  const labelMatch = cleaned.match(/(?:verdict|decision|code)\s*[:=-]\s*([0-3])\b/i);
  if (labelMatch) {
    return { verdict: Number(labelMatch[1]) as GuardianVerdictCode, valid: true };
  }

  return { verdict: 0, valid: false };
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
    generateFn?: AIGenerateFn;
  }
): Promise<FocusDecisionResult> {
  const inferenceMode = options?.inferenceMode || 'prefer_on_device';
  const cloudModel = options?.cloudModel || DEFAULT_CLOUD_MODEL;
  const generateFn = options?.generateFn || ((req: AIGenerateRequest) => aiService.generate(req));

  const userPrompt = buildClassifierUserPrompt(input);

  try {
    const result = await generateFn({
      role: 'focus-decision',
      systemInstruction: CLASSIFIER_SYSTEM_PROMPT,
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
    const parsed = parseDecisionVerdict(rawText);

    if (!parsed.valid) {
      console.warn(
        `[AI1] Unparseable verdict "${rawText}" (${result.source}/${result.model}); failing safe to ALLOW.`
      );
      return {
        verdict: 0,
        source: result.source,
        rawText,
        valid: false,
        fallbackSafety: true,
        reason: DEFAULT_VERDICT_REASONS[0],
      };
    }

    return {
      verdict: parsed.verdict,
      source: result.source,
      rawText,
      valid: true,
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
      fallbackSafety: true,
      reason: DEFAULT_VERDICT_REASONS[0],
      error: errMsg,
    };
  }
}
