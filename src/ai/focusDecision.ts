import {
  CLASSIFIER_STAGE1_SYSTEM_PROMPT,
  CLASSIFIER_SYSTEM_PROMPT,
  GOAL_VALIDATION_SYSTEM_PROMPT,
  buildClassifierUserPrompt,
  buildGoalValidationPrompt,
  type PageContextInput,
} from './prompts';
import { aiService } from './service';
import {
  getDefaultCloudModel,
  normalizeCloudModel,
  normalizeInferencePreference,
  supportsZeroThinkingBudget,
} from './config';
import {
  DEFAULT_SHORT_VIDEO_PATTERNS,
  isDomainMatch,
  isEligibleWebUrl,
  matchUrlAgainstPattern,
  normalizeGuardianUrl,
} from '../lib/urlUtils';
import {
  AIServiceError,
  type AICloudModel,
  type AIGenerateRequest,
  type AIGenerateResult,
  type AIGenerateStreamCallbacks,
  type AIInferencePreference,
  type AIServiceErrorCode,
} from './types';
import type { GoalValidationResult, GuardianVerdictCode } from '../types';

export { isEligibleWebUrl, normalizeGuardianUrl };

const GOAL_VALIDATION_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    valid: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['valid'],
};

export interface FocusDecisionResult {
  verdict: GuardianVerdictCode;
  source: 'on_device' | 'in_cloud';
  rawText: string;
  valid: boolean;
  needsMoreInfo?: boolean;
  fallbackSafety: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  reason: string;
  error?: string;
  errorCode?: AIServiceErrorCode;
}

const DEFAULT_VERDICT_REASONS: Record<GuardianVerdictCode, string> = {
  0: 'This page fits your focus goal or is an essential utility.',
  1: 'Neutral starting page — giving you a moment before checking again.',
  2: 'This page pulls attention away from your current focus goal.',
};

const AUTH_DOMAIN_EXACT = new Set([
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'auth0.com',
  'okta.com',
  'duosecurity.com',
  'duo.com',
  'login.yahoo.com',
  'signin.aws.amazon.com',
]);

const AUTH_SUBDOMAIN_PREFIXES = ['accounts.', 'auth.', 'login.', 'sso.', 'oauth.', 'id.'];
const AUTH_PATH_RE =
  /^\/(?:oauth2?|authorize|signin|sign-in|login|log-in|sso|saml|2fa|mfa|verify-email|forgot-password|reset-password)(?:\/|$)/i;

const SEARCH_ENGINE_DOMAINS = new Set([
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'search.brave.com',
  'ecosia.org',
  'kagi.com',
  'startpage.com',
]);

const BARE_FEED_PATHS = new Set([
  '/',
  '/home',
  '/feed',
  '/explore',
  '/trending',
  '/reels',
  '/shorts',
  '/popular',
  '/all',
  '/discover',
  '/for-you',
  '/following',
]);

const BARE_DISTRACTION_FEED_DOMAINS = new Set([
  'youtube.com',
  'm.youtube.com',
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'm.facebook.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'old.reddit.com',
  'netflix.com',
  'twitch.tv',
  'threads.net',
  'snapchat.com',
  'pinterest.com',
]);

// Categories in website-categories.json:
// 0 Social, 1 Video, 2 Short Video, 3 Gaming, 6 Entertainment, 10 Adult, 11 Gambling, 12 Dating
const HARD_DISTRACTION_CATEGORIES = new Set([10, 11, 12]);
const FEED_DISTRACTION_CATEGORIES = new Set([0, 1, 2, 3, 6]);

export interface LocalFastPathInput {
  goal: string;
  url: string;
  domain: string;
  categoryIndex?: number;
  isBlockAllExceptEnabled?: boolean;
  focusAllowedSites?: string[];
  hasManualBlockRule?: boolean;
}

export interface LocalFastPathResult {
  verdict: GuardianVerdictCode;
  reason: string;
}

function goalMentionsAny(goalLower: string, keywords: string[]): boolean {
  return keywords.some((kw) => kw && goalLower.includes(kw));
}

/**
 * Instant 0ms local pre-filter before calling AI1.
 * Handles unmistakable utilities (auth/blank search/active allowlist) and
 * hard safety/manual blocks (adult/gambling/dating categories or active manual block rules).
 * General distraction feeds & short videos are evaluated by AI1 so it can stream a contextual reason.
 */
export function evaluateLocalFastPath(input: LocalFastPathInput): LocalFastPathResult | null {
  const domain = (input.domain || '').toLowerCase().replace(/^www\./, '');
  const goalLower = (input.goal || '').toLowerCase();
  if (!domain) return null;

  let pathname = '/';
  let hasSearchQuery = false;
  try {
    const parsed = new URL(input.url);
    pathname = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
    hasSearchQuery = Boolean(
      parsed.searchParams.get('q') ||
        parsed.searchParams.get('query') ||
        parsed.searchParams.get('p') ||
        parsed.searchParams.get('s') ||
        parsed.searchParams.get('search_query')
    );
  } catch {
    pathname = '/';
  }

  // 1. Essential auth / SSO / 2FA pages -> instant ALLOW
  if (
    AUTH_DOMAIN_EXACT.has(domain) ||
    AUTH_SUBDOMAIN_PREFIXES.some((prefix) => domain.startsWith(prefix)) ||
    AUTH_PATH_RE.test(pathname)
  ) {
    return { verdict: 0, reason: 'Essential sign-in or authentication page.' };
  }

  // 2. Blank search engine homepages (no search query yet) -> instant ALLOW
  const isSearchDomain =
    SEARCH_ENGINE_DOMAINS.has(domain) || domain.startsWith('google.');
  if (isSearchDomain && (pathname === '/' || pathname === '/webhp') && !hasSearchQuery) {
    return { verdict: 0, reason: 'Blank search page — waiting for your search query.' };
  }

  // 3. Explicit Deep Work allowlist (only when "Block All Except Allowlist" is enabled)
  if (
    input.isBlockAllExceptEnabled &&
    Array.isArray(input.focusAllowedSites) &&
    input.focusAllowedSites.some((allowed) => isDomainMatch(allowed, domain))
  ) {
    return { verdict: 0, reason: 'Domain is on your active Deep Work allowlist.' };
  }

  const domainBase = domain.split('.')[0] || domain;

  // 4. Hard non-work categories (Adult / Gambling / Dating) -> instant BLOCK
  if (
    input.categoryIndex !== undefined &&
    HARD_DISTRACTION_CATEGORIES.has(input.categoryIndex) &&
    !goalMentionsAny(goalLower, [domain, domainBase])
  ) {
    return {
      verdict: 2,
      reason: `Keeping ${domain} paused so your focus session stays on track.`,
    };
  }

  // 5. Active manual block rule -> instant BLOCK (no need to ask AI)
  if (input.hasManualBlockRule) {
    return { verdict: 2, reason: 'Blocked by your active focus rules.' };
  }

  return null;
}

/**
 * Safety-net fallback for unmistakable short-video feeds & bare distraction homepages
 * if AI1 is offline/errored or failed to block a non-goal distraction feed.
 */
export function evaluateObviousDistractionFallback(
  input: LocalFastPathInput
): LocalFastPathResult | null {
  const domain = (input.domain || '').toLowerCase().replace(/^www\./, '');
  const goalLower = (input.goal || '').toLowerCase();
  if (!domain) return null;

  let pathname = '/';
  try {
    const parsed = new URL(input.url);
    pathname = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
  } catch {
    pathname = '/';
  }

  const domainBase = domain.split('.')[0] || domain;

  const isShortVideo = DEFAULT_SHORT_VIDEO_PATTERNS.some(
    (pattern) => matchUrlAgainstPattern(input.url, pattern).matches
  );
  if (
    isShortVideo &&
    !goalMentionsAny(goalLower, ['short', 'shorts', 'reel', 'reels', 'tiktok', 'video edit', 'social media'])
  ) {
    return {
      verdict: 2,
      reason: `Short-form videos on ${domain} easily derail your "${(input.goal || 'focus').slice(0, 32)}" session.`,
    };
  }

  const isBareFeedPath = BARE_FEED_PATHS.has(pathname.toLowerCase());
  const isWatchWithoutVideo =
    domain.includes('youtube.com') && pathname.toLowerCase() === '/watch' && !input.url.includes('v=');

  if (isBareFeedPath || isWatchWithoutVideo) {
    const isFeedDomain =
      BARE_DISTRACTION_FEED_DOMAINS.has(domain) ||
      (input.categoryIndex !== undefined &&
        FEED_DISTRACTION_CATEGORIES.has(input.categoryIndex) &&
        domain !== 'linkedin.com');

    if (
      isFeedDomain &&
      !goalMentionsAny(goalLower, [
        domain,
        domainBase,
        'social media',
        'entertainment',
        'streaming',
        'gaming',
        'youtube',
        'reddit',
      ])
    ) {
      return {
        verdict: 2,
        reason: `The ${domain} home feed isn't helping you finish "${(input.goal || 'focus').slice(0, 32)}".`,
      };
    }
  }

  return null;
}

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fp_${(hash >>> 0).toString(16)}`;
}

function normalizeTitleForFingerprint(title?: string): string {
  return (title || '')
    .replace(/^\(\d+\+?\)\s*/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Computes a deterministic FNV-1a fingerprint over the normalized page title
 * (ignoring unread notification count prefixes like "(3) ") for fast tab-switch cache hits.
 */
export function computeTitleFingerprint(title?: string): string {
  const normTitle = normalizeTitleForFingerprint(title);
  if (!normTitle) return '';
  return fnv1aHash(normTitle);
}

/**
 * Computes a deterministic FNV-1a fingerprint over normalized title & text excerpt
 * so meaningful content changes on the same URL trigger a fresh AI1 evaluation.
 */
export function computeContentFingerprint(title?: string, snippet?: string): string {
  const normTitle = normalizeTitleForFingerprint(title);
  const normSnippet = (snippet || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 80)
    .join(' ')
    .slice(0, 400);

  if (!normSnippet) return '';
  return fnv1aHash(`${normTitle}|${normSnippet}`);
}

function cleanExtractedReason(rawReason?: string): string | undefined {
  if (!rawReason) return undefined;
  const cleaned = rawReason
    .replace(/^[\s|:\-–—*`"']+/, '')
    .replace(/[\s*`"']+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  if (cleaned.length < 4) return undefined;
  if (/^(?:ALLOW|WAIT|BLOCK|NEED_MORE_INFO|MORE_INFO)$/i.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

/**
 * Extracts a streaming BLOCK verdict (2) and partial reason as soon as the leading command
 * digit appears in AI1's output stream, without waiting for the sentence to finish.
 */
export function parseStreamingVerdictPrefix(rawText: string): {
  verdict: 2;
  partialReason: string;
} | null {
  const trimmedStart = (rawText || '').replace(/^\s+/, '');
  if (!trimmedStart) return null;

  const match =
    trimmedStart.match(
      /^[`"'*(\s]*(2)(?:\*{0,2}|[`"')]*)(?:\s*\|\s*|\s*[-:–—]\s*|\s+|$)([\s\S]*)$/
    ) ||
    trimmedStart.match(
      /^(?:verdict|decision|code)\s*[:=-]?\s*[`"'*(\s]*(2)(?:\*{0,2}|[`"')]*)(?:\s*\|\s*|\s*[-:–—]\s*|\s+|$)([\s\S]*)$/i
    );

  if (!match) return null;
  const verdict = 2 as const;
  const rawRest = (match[2] || '')
    .replace(/^[\s|:\-–—*`"']+/, '')
    .replace(/[`*]+$/g, '');
  const partialReason = /^BLOCK$/i.test(rawRest.trim()) ? '' : rawRest.slice(0, 160);
  return { verdict, partialReason };
}

/**
 * Parses AI1's verdict (0 | 1 | 2) or Stage-1 `3` / `NEED_MORE_INFO`,
 * plus optional `|<short reason>` rationale for 2 (BLOCK).
 * Tolerates single-digit responses, trailing rationale, punctuation, markdown, or keyword labels
 * so valid BLOCK (2) verdicts are never silently discarded.
 */
export function parseDecisionVerdict(
  rawText: string,
  allowMoreInfo: boolean = false
): {
  verdict: GuardianVerdictCode;
  needsMoreInfo: boolean;
  valid: boolean;
  reason?: string;
} {
  const cleaned = (rawText || '').trim();
  if (!cleaned) {
    return { verdict: 0, needsMoreInfo: false, valid: false };
  }

  if (allowMoreInfo) {
    if (
      /^[`"'*(\s]*3(?:\b|[^0-9])/.test(cleaned) ||
      /\b(?:NEED_MORE_INFO|MORE_INFO)\b/i.test(cleaned) ||
      /(?:verdict|decision|code)\s*[:=-]\s*3\b/i.test(cleaned)
    ) {
      return { verdict: 0, needsMoreInfo: true, valid: true };
    }
  }

  // Exact single digit match
  if (/^[0-2]$/.test(cleaned)) {
    return { verdict: Number(cleaned) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  // Pipe-delimited format: "2|Gaming stream unrelated to studying"
  const pipeMatch = cleaned.match(/^[`"'*(\s]*([0-2])\s*\|\s*(.+)$/);
  if (pipeMatch) {
    const verdict = Number(pipeMatch[1]) as GuardianVerdictCode;
    return {
      verdict,
      needsMoreInfo: false,
      valid: true,
      reason: verdict === 2 ? cleanExtractedReason(pipeMatch[2]) : undefined,
    };
  }

  // Leading digit with optional markdown/punctuation/rationale (e.g. "2 - Unrelated", "**2**", "2\nReason...")
  const leadingMatch = cleaned.match(/^[`"'*(\s]*([0-2])(?:\b|[^0-9])([\s\S]*)$/);
  if (leadingMatch) {
    const verdict = Number(leadingMatch[1]) as GuardianVerdictCode;
    return {
      verdict,
      needsMoreInfo: false,
      valid: true,
      reason: verdict === 2 ? cleanExtractedReason(leadingMatch[2]) : undefined,
    };
  }

  // Labeled digit anywhere (e.g. "Decision: 2", "Verdict: 2 (BLOCK)")
  const labelMatch = cleaned.match(/(?:verdict|decision|code)\s*[:=-]?\s*[`"'*(\s]*([0-2])\b/i);
  if (labelMatch) {
    return { verdict: Number(labelMatch[1]) as GuardianVerdictCode, needsMoreInfo: false, valid: true };
  }

  // Keyword fallback if model answered with word instead of digit
  if (/\bBLOCK\b/i.test(cleaned)) {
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
export type AIGenerateStreamFn = (
  request: AIGenerateRequest,
  callbacks?: AIGenerateStreamCallbacks
) => Promise<AIGenerateResult>;

export interface FocusDecisionStreamCallbacks {
  onVerdictDetected?: (verdict: 2) => void;
  onReasonChunk?: (partialReason: string, verdict: 2) => void;
}

let inFlightPrewarmPromise: Promise<void> | null = null;

/**
 * Quietly pre-warms AI1's primary 1-pass, Stage-1, and goal-validation on-device sessions
 * sequentially when on-device inference is enabled and the local model is already available.
 */
export function prewarmFocusDecisionModel(
  inferenceMode: AIInferencePreference = 'prefer_on_device'
): Promise<void> {
  const normalized = normalizeInferencePreference(inferenceMode);
  if (normalized !== 'prefer_on_device' && normalized !== 'only_on_device') {
    return Promise.resolve();
  }
  if (inFlightPrewarmPromise) {
    return inFlightPrewarmPromise;
  }

  inFlightPrewarmPromise = (async () => {
    try {
      const primaryOk = await aiService
        .prewarmRole('focus-decision', CLASSIFIER_SYSTEM_PROMPT)
        .catch(() => false);
      if (!primaryOk) return;
      await aiService
        .prewarmRole('focus-decision', CLASSIFIER_STAGE1_SYSTEM_PROMPT)
        .catch(() => false);
      await aiService
        .prewarmRole('goal-validation', GOAL_VALIDATION_SYSTEM_PROMPT)
        .catch(() => false);
    } finally {
      inFlightPrewarmPromise = null;
    }
  })();

  return inFlightPrewarmPromise;
}

/**
 * AI1 Contextual Focus Decision Engine.
 * Strictly routes all inference through centralized `aiService.generate` / `aiService.generateStream`
 * (preferring on-device Gemini Nano with cloud Gemini fallback via Firebase AI Logic).
 */
export async function evaluateFocusDecision(
  input: PageContextInput,
  options?: {
    inferenceMode?: AIInferencePreference;
    cloudModel?: AICloudModel;
    allowMoreInfo?: boolean;
    generateFn?: AIGenerateFn;
    generateStreamFn?: AIGenerateStreamFn;
    streamCallbacks?: FocusDecisionStreamCallbacks;
    signal?: AbortSignal;
  }
): Promise<FocusDecisionResult> {
  const inferenceMode = normalizeInferencePreference(options?.inferenceMode);
  const cloudModel = normalizeCloudModel(options?.cloudModel || getDefaultCloudModel());
  const allowMoreInfo = Boolean(options?.allowMoreInfo);
  const useStream = Boolean(options?.streamCallbacks && !options?.generateFn);
  const generateFn = options?.generateFn || ((req: AIGenerateRequest) => aiService.generate(req));
  const generateStreamFn =
    options?.generateStreamFn ||
    ((req: AIGenerateRequest, cbs?: AIGenerateStreamCallbacks) => aiService.generateStream(req, cbs));

  const userPrompt = buildClassifierUserPrompt(input, allowMoreInfo);
  const systemInstruction = allowMoreInfo ? CLASSIFIER_STAGE1_SYSTEM_PROMPT : CLASSIFIER_SYSTEM_PROMPT;

  const request: AIGenerateRequest = {
    role: 'focus-decision',
    systemInstruction,
    prompt: userPrompt,
    inferenceMode,
    cloudModel,
    signal: options?.signal,
    generationConfig: {
      maxOutputTokens: 64,
      ...(supportsZeroThinkingBudget(cloudModel)
        ? { thinkingConfig: { thinkingBudget: 0 } }
        : {}),
    },
  };

  try {
    let detectedVerdict: 2 | null = null;
    let lastEmittedReason = '';

    const result = useStream
      ? await generateStreamFn(request, {
          onChunk: (_delta, accumulated) => {
            const streamed = parseStreamingVerdictPrefix(accumulated);
            if (!streamed) return;
            if (detectedVerdict === null) {
              detectedVerdict = streamed.verdict;
              options?.streamCallbacks?.onVerdictDetected?.(detectedVerdict);
            }
            if (streamed.partialReason && streamed.partialReason !== lastEmittedReason) {
              lastEmittedReason = streamed.partialReason;
              options?.streamCallbacks?.onReasonChunk?.(streamed.partialReason, detectedVerdict);
            }
          },
          onFallback: () => {
            detectedVerdict = null;
            lastEmittedReason = '';
          },
        })
      : await generateFn(request);

    const rawText = (result.text || '').trim();
    const parsed = parseDecisionVerdict(rawText, allowMoreInfo);

    if (!parsed.valid) {
      const rawResp = result.rawResponse as any;
      const finishReason = rawResp?.candidates?.[0]?.finishReason;
      const blockReason = rawResp?.promptFeedback?.blockReason;
      if (finishReason === 'SAFETY' || Boolean(blockReason)) {
        const safetyVerdict: GuardianVerdictCode = 2;
        console.warn(
          `[AI1] Cloud response blocked by safety filter (${blockReason || finishReason}); returning verdict ${safetyVerdict}.`
        );
        return {
          verdict: safetyVerdict,
          source: result.source,
          rawText,
          valid: true,
          needsMoreInfo: false,
          fallbackSafety: false,
          reason: 'Page content triggered safety review — confirm if needed for your goal.',
        };
      }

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
      fallbackUsed: result.fallbackUsed,
      fallbackReason: result.fallbackReason,
      reason: parsed.reason || DEFAULT_VERDICT_REASONS[parsed.verdict],
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errorCode = err instanceof AIServiceError ? err.code : undefined;
    console.warn('[AI1] Evaluation failed, failing safe to ALLOW:', errMsg);
    return {
      verdict: 0,
      source: inferenceMode === 'only_on_device' ? 'on_device' : 'in_cloud',
      rawText: '',
      valid: false,
      needsMoreInfo: false,
      fallbackSafety: true,
      reason: DEFAULT_VERDICT_REASONS[0],
      error: errMsg,
      errorCode,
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

const EXPLICIT_REFUSAL_RE =
  /^(?:nothing|no\s*goal|none|idk|i\s*don'?t\s*know|bored|just\s*browsing|anything|whatever|n\/?a)$/i;
const KEYBOARD_MASH_RE = /(?:asdf|qwer|zxcv|hjkl|uiop|jklm|(.)\1{3,}|[bcdfghjklmnpqrstvwxyz]{5,})/i;

/**
 * Checks clearly valid or clearly invalid goals locally in 0ms so real tasks
 * start without waiting on an AI round-trip, reserving AI only for ambiguous single tokens.
 */
function checkGoalLocally(trimmed: string): GoalValidationResult | null {
  if (trimmed.length < 2 || !/[a-zA-Z0-9\p{L}]/u.test(trimmed)) {
    return {
      valid: false,
      reason: 'Please enter a short task or goal (e.g. "Review project PRs").',
    };
  }
  if (/^\d+$/.test(trimmed) || /^(.)\1{3,}$/.test(trimmed)) {
    return {
      valid: false,
      reason: 'Please enter a real focus task (e.g. "Study chapter 4" or "Fix auth bug").',
    };
  }
  if (EXPLICIT_REFUSAL_RE.test(trimmed)) {
    return {
      valid: false,
      reason: 'Pick even a quick goal so Guardian knows what to allow (e.g. "Research React docs").',
    };
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  const hasNonAsciiLetters = /[^\x00-\x7F]/.test(trimmed) && /\p{L}/u.test(trimmed);

  // Instant-allow non-ASCII multi-word goals without English keyboard-mash heuristics
  if (hasNonAsciiLetters && words.length >= 2) {
    return { valid: true };
  }

  // Instant-allow clearly real multi-word tasks (2+ letter-bearing words without keyboard mash)
  const realWords = words.filter((w) => /[a-zA-Z\p{L}]{2,}/u.test(w));
  if (realWords.length >= 2 && !KEYBOARD_MASH_RE.test(trimmed)) {
    return { valid: true };
  }

  return null;
}

/**
 * Validates a user's focus goal: resolves obvious tasks & obvious gibberish/refusals in 0ms,
 * and calls AI only for ambiguous single-word or suspicious inputs.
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
  const localCheck = checkGoalLocally(trimmed);
  if (localCheck) {
    return localCheck;
  }

  const inferenceMode = normalizeInferencePreference(options?.inferenceMode);
  const cloudModel = normalizeCloudModel(options?.cloudModel || getDefaultCloudModel());
  const generateFn = options?.generateFn || ((req: AIGenerateRequest) => aiService.generate(req));

  try {
    const result = await generateFn({
      role: 'goal-validation',
      systemInstruction: GOAL_VALIDATION_SYSTEM_PROMPT,
      prompt: buildGoalValidationPrompt(trimmed),
      responseMode: 'json',
      inferenceMode,
      cloudModel,
      generationConfig: {
        maxOutputTokens: 96,
        responseJsonSchema: GOAL_VALIDATION_RESPONSE_SCHEMA,
        ...(supportsZeroThinkingBudget(cloudModel)
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : {}),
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
