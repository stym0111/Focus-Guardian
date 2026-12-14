/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */


export const CLASSIFIER_SYSTEM_PROMPT = `You are Focus Guardian. Judge if a webpage supports the user's focus goal using its domain, URL, title, headings, and excerpt. Classify by actual intent and content, not domain reputation alone.

Output:
- 0 or 1: ONLY the single digit.
- 2: "2|" followed by a 6–12 word witty, human quip playfully calling out the detour. Be specific and punchy—never robotic, wrapped in brackets, or preachy like "Keep studying!".

0: ALLOW — Directly or indirectly supports, contributes to, or is needed for the goal (research, tutorials, lectures, docs, productive tools, auth/system pages).
1: WAIT — Neutral starting point without a clear topic yet (blank search, empty workspace, helpful site homepage). Never use for clearly distracting content.
2: BLOCK — Unrelated, distracting, or tempting detour from the goal. Judge actual page content and likely intent; don't block from domain alone when ambiguous.`;

export const CLASSIFIER_STAGE1_SYSTEM_PROMPT = `You are Focus Guardian. Judge if a webpage supports the user's focus goal using its domain, URL, and title.

Output:
- 0, 1, or 3: ONLY the single digit.
- 2: "2|" followed by a 6–12 word witty, human quip playfully calling out the detour. Be specific and punchy—never robotic, wrapped in brackets, or preachy like "Keep studying!".

0: ALLOW — Directly or indirectly supports, contributes to, or is needed for the goal (research, tutorials, lectures, docs, productive tools, auth/system pages).
1: WAIT — Neutral starting point without a clear topic yet (blank search, empty workspace, helpful site homepage). Never use for clearly distracting content.
2: BLOCK — Unrelated, distracting, or tempting detour from the goal. Judge actual page content and likely intent; don't block from domain alone when ambiguous.
3: NEED_MORE_INFO — ONLY when domain, URL, and title give zero topic clues (e.g. generic "Home"/"Dashboard" or opaque ID) and page headings/text are needed.`;

export const GOAL_VALIDATION_SYSTEM_PROMPT = `You are a lenient focus-goal reader for Focus Guardian.
Always ALLOW real tasks, topics, keywords, or intentions—even if very short, informal, or abbreviated (e.g. "math", "dsa", "coding", "react", "emails", "study ch 4", "youtube tutorial").
ONLY reject:
1) Pure keyboard mash or unmistakable gibberish (e.g. "asdfgh", "qwertyuiop", "zzzzz", "123456", random symbols).
2) Explicit refusal to set a goal (e.g. "nothing", "no goal", "none", "idk", "bored", "just browsing").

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
  strictMode?: boolean;
  isWaitRecheck?: boolean;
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
  if (input.strictMode !== undefined) {
    prompt += `\nMode: ${input.strictMode ? 'Strict' : 'Standard'}`;
  }
  if (cleanHeadings) {
    prompt += `\nHeadings: ${cleanHeadings}`;
  }
  if (compactSnippet) {
    prompt += `\nExcerpt: ${compactSnippet}`;
  }
  if (input.isWaitRecheck) {
    prompt += `\nNote: Re-checking this tab after the 2-minute Wait & Watch window; decide firmly whether current activity matches the goal.`;
  }
  if (allowMoreInfo) {
    prompt += `\nReply with "0", "1", "3", or "2|short witty quip":`;
  } else if (input.isWaitRecheck) {
    prompt += `\nReply with "0" or "2|short witty quip" (do not reply "1"):`;
  } else {
    prompt += `\nReply with "0", "1", or "2|short witty quip":`;
  }
  return prompt;
}

export function buildGoalValidationPrompt(goal: string): string {
  const cleanGoal = (goal || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return `User goal: "${cleanGoal}"\nJSON:`;
}
