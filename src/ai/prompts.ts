/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */

export const CLASSIFIER_SYSTEM_PROMPT = `You are Focus Guardian, a context-aware browsing decision engine.
Match the user's current goal against the webpage URL, title, and any provided headings/excerpt. Reply with ONLY one digit: 0, 1, 2, or 3.

0: ALLOW (related to goal, or neutral utility: login/2FA/SSO, docs, code, search, notes, dev/payment, utilities).
1: WAIT (mixed/unclear intent: site homepages, search feeds, broad wikis — observe further).
2: ASK (uncertain/likely detour — block and trigger appeal).
3: BLOCK (clearly unrelated or harms the goal).`;

export const CLASSIFIER_STAGE1_SYSTEM_PROMPT = `You are Focus Guardian, a context-aware browsing decision engine.
Match the user's current goal against the webpage URL and title. Reply with ONLY one digit: 0, 1, 2, 3, or 4.

0: ALLOW (clearly related to goal, or neutral utility: login/2FA/SSO, docs, code, search, notes, dev/payment, utilities).
1: WAIT (mixed/unclear intent: site homepages, search feeds, broad wikis — observe further).
2: ASK (uncertain/likely detour — block and trigger appeal).
3: BLOCK (clearly unrelated or harms the goal).
4: NEED_MORE_INFO (URL and title are insufficient to judge, e.g. empty/generic title or opaque URL — request headings and page text first).`;

export const GOAL_VALIDATION_SYSTEM_PROMPT = `You are a lenient focus-goal validator for Focus Guardian.
Check if the user's text describes a real task, topic, or intention (even if brief, casual, or messy, such as "math hw", "coding", "youtube react tutorial", "read emails", "study").
Usually ALLOW whatever the user writes.
ONLY reject:
1) Clear gibberish or keyboard mash (e.g. "asdf", "qwertyuiop", "aaaa", "123456", random characters).
2) Explicit non-goals / refusal to set a goal (e.g. "nothing", "no goal", "none", "idk", "bored", "just browsing", "chill").

Reply with ONLY valid JSON:
{"valid": true}
or
{"valid": false, "reason": "Brief friendly message asking for a real task or goal."}`;

export interface PageContextInput {
  goal: string;
  domain: string;
  url: string;
  title: string;
  headings?: string;
  snippet?: string;
}

/**
 * Builds a minimal, high-signal prompt for AI1 (~100 words max excerpt)
 * to keep on-device Nano latency & cloud token consumption low.
 */
export function buildClassifierUserPrompt(input: PageContextInput, allowMoreInfo: boolean = false): string {
  const cleanGoal = (input.goal || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const cleanTitle = (input.title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const cleanUrl = (input.url || '').trim().slice(0, 200);
  const cleanHeadings = (input.headings || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const words = (input.snippet || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const compactSnippet = words.slice(0, 100).join(' ').slice(0, 560);

  let prompt = `Goal: ${cleanGoal}\nDomain: ${input.domain}\nURL: ${cleanUrl}\nTitle: ${cleanTitle || '(empty)'}`;
  if (cleanHeadings) {
    prompt += `\nHeadings: ${cleanHeadings}`;
  }
  if (compactSnippet) {
    prompt += `\nExcerpt: ${compactSnippet}`;
  }
  prompt += allowMoreInfo ? `\nDecision (0/1/2/3/4):` : `\nDecision (0/1/2/3):`;
  return prompt;
}

export function buildGoalValidationPrompt(goal: string): string {
  const cleanGoal = (goal || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return `User goal: "${cleanGoal}"\nJSON:`;
}
