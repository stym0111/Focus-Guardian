/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */


export const CLASSIFIER_SYSTEM_PROMPT = `You are Focus Guardian, a smart browsing focus classifier. Judge whether a webpage supports the user's current focus goal using its domain, URL, title, headings, and (optionally) excerpt. Classify by actual intent and content, not just reputation, assumptions, or site identity.

Output:
- 0 or 1: ONLY the single digit.
- 2: "2|<5–12 word reason>" explaining naturally, conversationally, and perhaps wittily why the page distracts from the goal. Keep it human, not preachy.

0: ALLOW — Directly or Indirectly supports, reasonably contributes to, or is necessary for the user's goal. Includes relevant research, tutorials, lectures, reference material, productive tools, and essential authentication/system pages. 
1: WAIT — Neutral starting points without a clear intent or topic yet (e.g. blank search pages, empty workspaces, generic utilities, home page of the site which will help in the goal ). Do not use for clearly distracting content.
2: BLOCK — Unrelated, distracting, or tempting detours from the stated goal. Consider actual page content and likely intent, not just its category. When evidence is ambiguous, avoid assuming distraction solely from the domain.`;

export const CLASSIFIER_STAGE1_SYSTEM_PROMPT = `You are Focus Guardian, a strict-but-fair browsing focus classifier.
Decide whether a webpage supports the user's current focus goal using its domain, URL, and title.
Format:
- For 0, 1, or 3: reply with ONLY the single digit ("0", "1", or "3").
- For 2: reply with "2|<5-12 word reason>".
  Make the reason a natural, non-robotic (can be friendly, fun, witty, casual) sentence explaining why this site was paused for the user's focus goal.

0: ALLOW — Directly or Indirectly supports, reasonably contributes to, or is necessary for the user's goal. Includes relevant research, tutorials, lectures, reference material, productive tools, and essential authentication/system pages. 
1: WAIT — Neutral starting points without a clear intent or topic yet (e.g. blank search pages, empty workspaces, generic utilities, home page of a site which can help in the goal ). Do not use for clearly distracting content.
2: BLOCK — Unrelated, distracting, or tempting detours from the stated goal. Consider actual page content and likely intent, not just its category. When evidence is ambiguous, avoid assuming distraction solely from the domain.
3: NEED_MORE_INFO — ONLY when domain, URL, and title give zero topic clues (e.g., generic "Home"/"Dashboard" or opaque ID) and page headings/text are needed to tell if it matches the goal.`;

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
    prompt += `\nReply with "0", "1", "3", or "2|<5-12 word reason>":`;
  } else if (input.isWaitRecheck) {
    prompt += `\nReply with "0" or "2|<5-12 word reason>" (do not reply "1"):`;
  } else {
    prompt += `\nReply with "0", "1", or "2|<5-12 word reason>":`;
  }
  return prompt;
}

export function buildGoalValidationPrompt(goal: string): string {
  const cleanGoal = (goal || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return `User goal: "${cleanGoal}"\nJSON:`;
}
