/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */

export const CLASSIFIER_SYSTEM_PROMPT = `Classify if the webpage fits the user's focus goal. Reply with ONLY one digit: 0, 1, 2, or 3.

0 ALLOW: Supports the goal, or neutral tool (login/2FA/SSO, docs, code, search, notes, dev/payment, utilities).
1 WAIT: Mixed/unclear intent (site homepages, search feeds, broad wikis).
2 ASK: Likely detour, possibly valid.
3 BLOCK: Clear unrelated distraction (entertainment feeds, Shorts/Reels/TikTok, gaming, social scrolling, shopping, gossip).

When unsure, choose 0 or 1.`;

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
