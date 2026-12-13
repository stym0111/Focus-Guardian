/**
 * Token-efficient prompts for AI1 (Contextual Focus Decision Engine).
 * Guardian AI (AI2) prompts live in `src/ai/guardian/promptManager.ts`.
 */

export const CLASSIFIER_SYSTEM_PROMPT = `You are Focus Guardian, a strict-but-fair browsing focus classifier.
Decide whether a webpage supports the user's current focus goal based on its domain, URL, title, and any headings/excerpt.
Format:
- For 0 or 1: reply with ONLY the single digit ("0" or "1").
- For 2 or 3: reply with "2|<5-12 word reason>" or "3|<5-12 word reason>".
  The reason must be a natural, human-sounding, logical explanation (not robotic or overly stiff) explaining why this page was flagged or paused for the user's focus goal (e.g. "3|YouTube's home feed will pull you away from studying calculus.", "2|This forum thread looks tangential, so double-check if it helps your task.").

0: ALLOW — Directly supports or relates to the user's goal, OR is an essential auth/login/2FA/SSO/browser-system page.
1: WAIT — Neutral starting page with no topic yet (e.g., Utility, blank search engine homepage or blank workspace). NEVER return 1 for social media, video entertainment, gaming, shopping, news, or distraction feeds.
2: ASK — Borderline or mixed page that might relate to the goal (e.g., general forum/video search or tangential article) — pause and let the user explain.
3: BLOCK — Clearly unrelated to the user's goal or distracting (social media, entertainment videos/reels, gaming, shopping, sports, news, or feeds unrelated to the goal). Even homepages or short-video feeds of distracting sites (YouTube, Shorts, Reels, TikTok, Reddit, Instagram, X, Netflix, Twitch, Facebook) MUST be 3 unless the goal specifically requires them.`;

export const CLASSIFIER_STAGE1_SYSTEM_PROMPT = `You are Focus Guardian, a strict-but-fair browsing focus classifier.
Decide whether a webpage supports the user's current focus goal using its domain, URL, and title.
Format:
- For 0, 1, or 4: reply with ONLY the single digit ("0", "1", or "4").
- For 2 or 3: reply with "2|<5-12 word reason>" or "3|<5-12 word reason>".
  Make the reason a natural, transparent, non-robotic sentence explaining why this site was paused for the user's focus goal.

0: ALLOW — Clearly supports or relates to the user's goal, OR is an essential auth/login/2FA/SSO/browser-system page.
1: WAIT — Neutral starting page with no topic yet (e.g., blank Google Search homepage or empty workspace). NEVER return 1 for social media, video entertainment, gaming, shopping, news, or distraction feeds.
2: ASK — Borderline or mixed detour that might relate to the goal — pause and let the user explain.
3: BLOCK — Clearly unrelated to the user's goal or distracting (social media, entertainment videos/reels, gaming, shopping, sports, news, or feeds unrelated to the goal). Even homepages or short-video feeds of distracting sites (YouTube, Shorts, Reels, TikTok, Reddit, Instagram, X, Netflix, Twitch, Facebook) MUST be 3 unless the goal specifically requires them.
4: NEED_MORE_INFO — ONLY when domain, URL, and title give zero topic clues (e.g., generic "Home"/"Dashboard" or opaque ID) and page headings/text are needed to tell if it matches the goal.`;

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
  prompt += allowMoreInfo
    ? `\nReply with "0", "1", "4", "2|<5-12 word reason>", or "3|<5-12 word reason>":`
    : `\nReply with "0", "1", "2|<5-12 word reason>", or "3|<5-12 word reason>":`;
  return prompt;
}

export function buildGoalValidationPrompt(goal: string): string {
  const cleanGoal = (goal || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return `User goal: "${cleanGoal}"\nJSON:`;
}
