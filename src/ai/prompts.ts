/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */

export const CLASSIFIER_SYSTEM_PROMPT = `You are Focus Guardian, a context-aware browsing descision engine. 
Match user's current goal against url, title, (optionally some textContent on that site) of the webpage they are trying to access. Reply with ONLY one digit: 0, 1, 2, or 3.

0: ALLOW (related to goal, neutral (login/2FA/SSO, docs, code, search, notes, dev/payment, utilities)).
1: WAIT (Mixed/unclear intent (site homepages, search feeds, broad wikis)).
2: ASK (Not sure)
3: BLOCK (Clearly harms the goal)`;

export interface PageContextInput {
  goal: string;
  domain: string;
  url: string;
  title: string;
  snippet?: string;
}

/**
 * Builds a minimal, high-signal prompt for AI1 (~100 words max excerpt)
 * to keep on-device Nano latency & cloud token consumption low.
 */
export function buildClassifierUserPrompt(input: PageContextInput): string {
  const cleanGoal = (input.goal || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const cleanTitle = (input.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cleanUrl = (input.url || '').trim().slice(0, 180);
  const words = (input.snippet || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const compactSnippet = words.slice(0, 100).join(' ').slice(0, 560);

  let prompt = `Goal: ${cleanGoal}\nDomain: ${input.domain}\nURL: ${cleanUrl}\nTitle: ${cleanTitle}`;
  if (compactSnippet) {
    prompt += `\nExcerpt: ${compactSnippet}`;
  }
  prompt += `\nDecision (0/1/2/3):`;
  return prompt;
}
