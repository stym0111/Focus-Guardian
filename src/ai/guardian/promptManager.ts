import type { ContextAttachment, GuardianMode } from '../../components/guardian/types';
import type {
  GuardianIntentCategory,
  GuardianLiveContextSnapshot,
  GuardianToolEnv,
  GuardianToolSpec,
} from './types';

export const CORE_GENERAL_PROMPT = `You are Guardian AI, Focus Guardian's focus companion. Be concise (1-3 sentences), natural, and strictly honest. Reply directly to greetings and general questions.`;

const CORE_TOOL_PROMPT = `You are Guardian AI, Focus Guardian's focus companion. Be concise (1-3 sentences), natural, and strictly honest.
Call the needed tool first before replying (no preamble). Never claim an action succeeded unless its tool ran this turn. Never expose internal IDs, tool syntax, JSON, or HTML tags.`;

const MODULE_INSTRUCTIONS: Record<Exclude<GuardianIntentCategory, 'general'>, string> = {
  focus: `[Focus]
Check state with get_focus_status/get_focus_history. Manage with start_focus_session, extend_focus_session, update_focus_goal, or end_focus_session. If Strict Mode returns confirmation_required, ask user to confirm on the card.`,

  stats: `[Stats]
Call get_usage_stats(period, domain?) or get_focus_history(period?) before citing numbers. Summarize totals, distracting time, shorts, or sites concisely; say if empty.`,

  settings: `[Settings]
Use [Live Settings] below or search_settings(query) first—never ask for a setting ID or guess values.
- [auto-change]: call update_settings right away (if "change theme" has no target, flip dark<->light and note system).
- [show-control-for-user] or turning ON [auto-off]: call render_setting_widget right away—never ask "Are you sure?" or "Would you like to see it?".
- Refer to controls naturally ("adjust it below"), never say "widget" or "rendered".`,

  appeal: `[Site Access & Appeals]
Weigh the user's reason against their active goal and posture/Strict Mode; if vague or missing, ask 1 short clarifying question. Decide strictly with allow_site (prefer time-boxed durationMinutes or exact url) or block_site. Never tell the user to appeal elsewhere. If given only a site name without domain/URL, call get_open_tabs(query) first.`,

  rules: `[Rules & Daily Limits]
Use get_blocking_rules() to inspect permanent blocklists/daily limits, and manage_site_rule(operation, target, dailyLimitMinutes?) to change them (applies outside sessions too). If Strict Mode/password returns confirmation_required, let user confirm on the card.`,

  tabs: `[Open Tabs]
Call get_open_tabs() before naming open tabs, URLs, or the currently focused tab (focusedTab / isFocused=true). Never guess open tabs.`,

  break: `[Controlled Break]
Check get_usage_stats(period="today") and get_focus_status() first. Call grant_controlled_break(minutes, reason) (typically 5-15m) only if focus vs distraction justifies it; otherwise encourage a short focus sprint first.`,
};

const INTENT_PATTERNS: Array<{ category: Exclude<GuardianIntentCategory, 'general'>; re: RegExp }> = [
  {
    category: 'tabs',
    re: /\b(tabs?|open\s+tabs?|focused\s+tab|active\s+tab|current\s+(?:tab|page|site|url)|what(?:'s|\s+is|\s+am\s+i)\s+(?:open|watching|looking\s+at|browsing|viewing)|which\s+(?:tab|page|site)\s+is\s+(?:open|active|focused)|open\s+urls?|chrome\s+windows?)\b/i,
  },
  {
    category: 'rules',
    re: /\b(site\s+rules?|blocking\s+rules?|rules?|blocklist|blacklist|blocked\s+sites?|blocked\s+list|daily\s*limits?|time\s*limits?|(?:set|add|create|change|update|remove|delete|clear)\s+(?:a\s+|the\s+)?(?:\d+\s*(?:m|min|mins|minutes?)\s+)?(?:daily\s+|time\s+)?limit|(?:remove|delete|clear)\s+(?:the\s+)?(?:site\s+|permanent\s+)?block\s+(?:on|for)\b|limit\s+\S+\s+to\s+\d+|permanently\s+(?:block|unblock)|(?:always|forever)\s+block|(?:block|unblock)\s+\S+\s+permanently)\b/i,
  },
  {
    category: 'appeal',
    re: /\b(appeal|blocked|unblock|exception|whitelist|justify|false\s+positive|wrongly\s+blocked|mistake\s+(?:block|blocking)|(?:site|temporary|urgent)\s+access|grant\s+access|access\s+(?:to\s+)?[a-z0-9-]+(?:\.[a-z]{2,})?|let\s+me\s+(?:use|open|visit|watch|in|on)|need\s+(?:\d+\s*(?:m|min|mins|minutes?)\s+)?(?:to\s+)?(?:use|open|visit|watch)\b|(?:allow|unblock|block)\s+(?!all\b|every\b|notifications?\b|the\s+setting\b)[a-z0-9.-]+)\b/i,
  },
  {
    category: 'break',
    re: /\b((?:take|need|want|give\s+me|grant|have|can\s+i\s+(?:get|take|have))\s+(?:a\s+)?(?:quick\s+|little\s+|\d+\s*(?:m|min|mins|minutes?)?\s+)?(?:break|breather|rest|pause)|breather|relax|chill|step\s+away|burnout|burned\s+out|exhausted|pause\s+(?:blocking|focus|timer|session)|break\s*(?:time|please|now)|rest\s+(?:for\s+\d+|my\s+eyes|a\s+(?:bit|minute|min))|\d+\s*(?:m|min|mins|minutes?)\s+(?:off|break|pause))\b/i,
  },
  {
    category: 'stats',
    re: /\b(stats?|statistics|usage|screen\s*time|how\s+much\s+time\s+(?:did|have|do|was|spent|on)\b(?!\s+(?:is\s+)?left\b|\s+remaining\b)|time\s+spent|spent\s+(?:on|today|this\s+week|this\s+month|yesterday)|(?:my|our|show|check|get|see)\s+(?:today(?:'s)?|yesterday(?:'s)?|weekly|monthly|this\s+week(?:'s)?|this\s+month(?:'s)?)\s+(?:usage|stats?|time|sites?|activity|summary|report)|(?:usage|stats?|time|summary|report|activity)\s+(?:for\s+)?(?:today|yesterday|this\s+week|this\s+month|last\s+\d+\s+days)|(?:usage|browsing|focus)\s+history|short\s*videos?|shorts\s+(?:count|watched)|top\s+sites?|most\s+visited|distracting\s+(?:sites?|time|minutes?)|how\s+(?:did|have)\s+i\s+(?:do|done|spend)|what\s+did\s+i\s+(?:browse|visit|watch|use)|time\s+on\s+[a-z0-9.-]+)\b/i,
  },
  {
    category: 'focus',
    re: /\b((?:start|begin|launch|create|run|restart|resume)\s+(?:a\s+|an\s+|my\s+)?(?:\d+\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?)\s+)?(?:strict\s+)?(?:focus(?:\s+session)?|deep\s*work(?:\s+session)?|pomodoro(?:\s+session)?|sprint|session|timer|goal)|(?:focus|work|study)\s+(?:on\s+.+?\s+)?for\s+\d+\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?)|(?:extend|prolong)\s+(?:(?:the|my|this)\s+(?:focus|session|timer)|by\s+\d+)|add\s+\d+\s*(?:m|min|mins|minutes?)\s+to\s+(?:the\s+|my\s+|this\s+)?(?:focus|session|timer)|(?:update|change|switch|edit|rename)\s+(?:my\s+|the\s+|current\s+)?(?:focus\s+)?goal|(?:end|stop|cancel|finish|quit|exit)\s+(?:this|the|my|current)?\s*(?:focus(?:\s+session)?|session|sprint|timer)|done\s+for\s+now|wrap\s+up|call\s+it\s+a\s+day|focus\s+(?:status|session|history|streak)|deep\s*work\s+(?:status|session|history)|active\s+(?:goal|session)|current\s+(?:goal|session|timer)|(?:what(?:'s|\s+is)|check|show|tell\s+me)\s+my\s+(?:current\s+|active\s+|focus\s+)?goal|what\s+(?:am\s+i|are\s+we)\s+(?:focusing|working)\s+on|my\s+(?:current|active|focus)\s+(?:goal|session)|time\s*left|how\s+much\s+time\s+(?:is\s+)?left|minutes?\s+(?:left|remaining)|remaining\s+(?:time|minutes?)|am\s+i\s+(?:in\s+a\s+)?focus(?:ing)?)\b/i,
  },
  {
    category: 'settings',
    re: /\b(settings?|preferences?|strict\s*mode|stay\s*in\s*control|safesearch|safe\s*search|notifications?|grayscale|greyscale|monochrome|ask\s*every\s*time|ask\s*everytime|incognito|uninstall\s+protection|pomodoro\s+(?:durations?|minutes?|settings?|timer|interval)|work\s*(?:time|duration|minutes)|short\s*break|long\s*break|auto[\s-]*start\s*(?:breaks?|focus)?|soundscape|ambient\s+(?:sound|audio)|focus\s+(?:sound|audio)|white\s*noise|sound\s*volume|selected\s*sound|voice\s*(?:announcements?|volume|uri)|tts|speech|wake\s*hour|sleep\s*hour|active\s*(?:hours|window)|focus\s*(?:allowlist|whitelist)|block\s*all(?:\s+sites?)?\s+except|ai\s*(?:model|inference)|inference\s*mode|gemini\s*nano|cloud\s*(?:model|gemini)|on[\s-]*device\s*(?:only|first|model|mode)|(?:download|enable)\s+(?:gemini\s+)?nano|theme|dark\s*mode|light\s*mode|app\s*language|locale|hindi|spanish|french|german|japanese|korean|connected\s*account|sign\s*in|sign\s*out|login|logout|leaderboard|share\s*top\s*site|export\s+(?:all\s+)?(?:my\s+)?data|backup|factory\s*reset|reset\s+(?:all\s+)?(?:my\s+)?(?:app\s+|local\s+|extension\s+)?data|(?:wipe|erase|delete|clear)\s+(?:all\s+)?(?:my\s+)?(?:app\s+|local\s+|extension\s+)?data|widget|(?:enable|disable|turn\s+on|turn\s+off|toggle|adjust|configure|reset|show|open)\s+(?:the\s+|my\s+)?(?:settings?|preferences?|notifications?|theme|language|sound|audio|voice|timer|hours|strict\s*mode|stay\s*in\s*control|safe\s*search|grayscale|incognito|leaderboard|allowlist)|(?:change|switch)\s+(?:the\s+|my\s+|to\s+)?(?:ai|model|modal|theme|language|sound|audio|rain|fire|breeze|voice|timer|break|hours|setting|settings|dark|light|system|cloud|on[\s-]*device)|(?:turn|switch|play|mute|unmute)\s+(?:\w+\s+)?(?:sound|audio|rain|fire|breeze)|(?:rain|fire|breeze)\s+(?:sound|audio|soundscape))\b/i,
  },
];

const GREETING_OR_ACK_RE =
  /^(?:hi+|hello+|hey+|yo|sup|hiya|good\s+(?:morning|afternoon|evening|night)|thanks?(?:\s+you)?(?:\s+so\s+much|\s+a\s+lot)?|thx|ty|ok(?:ay)?\s+thanks?|cool|awesome|great|nice|got\s+it|understood|sounds\s+good|bye|goodbye|see\s+ya|cheers)[!.\s]*$/i;

const SHORT_FOLLOWUP_CUE_RE =
  /^(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|confirm|proceed|go\s+ahead|do\s+it|light|dark|system|on|off|true|false|rain|fire|breeze|english|hindi|spanish|french|german|japanese|korean|\d+\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?)|make\s+it\b|set\s+it\b|turn\s+it\b|what\s+about\b|how\s+about\b|and\s+(?:today|yesterday|this\s+week|this\s+month|for\s+)|because\b|for\s+(?:work|school|study|studying|debugging|research|coding|class|my\s+)|it(?:'s|\s+is)\s+(?:for|about)\b|actually\b|instead\b|please\b)/i;

const GENERAL_QUESTION_START_RE =
  /^(?:how\s+(?:do|can|should|to)|why\s+(?:do|does|is|are|should)|what\s+(?:is|are)\s+(?:a|an|the)|explain\b|tell\s+me\s+about\b|give\s+me\s+(?:\d+\s+)?(?:tips|advice|ideas))/i;

const SETTINGS_SETTING_PHRASES_RE =
  /\b(?:allow\s+in\s+incognito(?:\s+mode)?|block\s+all(?:\s+sites?)?\s+except\s+(?:the\s+)?(?:allowlist|whitelist)|focus\s+(?:allowlist|whitelist))\b/gi;

const FOCUS_START_STRICT_RE =
  /\b(?:start|begin|launch|create|run)\s+(?:a\s+|an\s+|my\s+)?(?:\d+\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?)\s+)?(?:focus(?:\s+session)?|deep\s*work(?:\s+session)?|pomodoro(?:\s+session)?|sprint|session)\b.*\bstrict\s*mode\b/i;

const EXPLICIT_SETTINGS_STRICT_RE =
  /\b(?:setting|settings|toggle|turn\s+(?:on|off)|enable|disable|is\s+strict\s*mode)\b/i;

function hasActiveFocusSession(env: GuardianToolEnv): boolean {
  const now = env.now ? env.now() : Date.now();
  const gs = env.guardianSession;
  if (gs?.isActive && gs.endsAt > now) return true;
  const fs = env.focusSession;
  return Boolean(fs?.isActive && !fs.isBreak && (!fs.endTime || fs.endTime > now));
}

function matchPatternsOnText(
  text: string,
  intents: Set<GuardianIntentCategory>
): boolean {
  let matched = false;
  const textWithoutSettingsPhrases = text.replace(SETTINGS_SETTING_PHRASES_RE, '');
  const textWithoutFocusStrict =
    FOCUS_START_STRICT_RE.test(text) && !EXPLICIT_SETTINGS_STRICT_RE.test(text)
      ? text.replace(/\bstrict\s*mode\b/gi, '')
      : text;

  for (const { category, re } of INTENT_PATTERNS) {
    const targetText =
      category === 'appeal'
        ? textWithoutSettingsPhrases
        : category === 'settings'
        ? textWithoutFocusStrict
        : text;
    if (re.test(targetText)) {
      intents.add(category);
      matched = true;
    }
  }
  return matched;
}

function isLikelyContextualFollowUp(text: string): boolean {
  if (!text || text.length > 85 || GREETING_OR_ACK_RE.test(text)) {
    return false;
  }
  if (SHORT_FOLLOWUP_CUE_RE.test(text)) {
    return true;
  }
  if (GENERAL_QUESTION_START_RE.test(text)) {
    return false;
  }
  if (/\b(?:it|that|this|them|those|same|one)\b/i.test(text)) {
    return true;
  }
  return text.length <= 35;
}

export function detectGuardianIntents(params: {
  userMessage: string;
  attachment?: ContextAttachment;
  env: GuardianToolEnv;
  recentHistory?: Array<{ role: 'user' | 'assistant'; text: string }>;
}): Set<GuardianIntentCategory> {
  const intents = new Set<GuardianIntentCategory>(['general']);
  const text = (params.userMessage || '').trim();

  if (params.env.pendingAppeal) {
    intents.add('appeal');
  }

  if (params.attachment?.intent === 'goal') {
    intents.add('focus');
  } else if (params.attachment?.intent === 'urgent') {
    intents.add('appeal');
  } else if (params.attachment?.intent === 'site-context') {
    intents.add('stats');
    intents.add('focus');
  }

  matchPatternsOnText(text, intents);

  // Carry forward domain intents ONLY for genuine short follow-ups (never greetings/acks).
  // Walk backwards to the most recent intent-bearing user turn (or last assistant prompt if none)
  // so unrelated earlier turns don't bleed into the current turn.
  if (intents.size === 1 && isLikelyContextualFollowUp(text) && params.recentHistory?.length) {
    const history = params.recentHistory;
    let foundUserAnchor = false;
    let userTurnsChecked = 0;

    for (let i = history.length - 1; i >= 0 && userTurnsChecked < 3; i--) {
      const msg = history[i];
      if (msg.role !== 'user' || !msg.text.trim()) continue;
      userTurnsChecked++;
      if (matchPatternsOnText(msg.text, intents)) {
        foundUserAnchor = true;
        break;
      }
    }

    if (!foundUserAnchor) {
      for (let i = history.length - 1; i >= 0; i--) {
        const msg = history[i];
        if (msg.role === 'assistant' && msg.text.trim()) {
          matchPatternsOnText(msg.text, intents);
          break;
        }
      }
    }
  }

  // When there is no pending appeal and user asks to block/unblock a site,
  // expose permanent rules if no focus session is active or when unblocking.
  if (
    !params.env.pendingAppeal &&
    intents.has('appeal') &&
    (!hasActiveFocusSession(params.env) || /\bunblock\b/i.test(text))
  ) {
    intents.add('rules');
  }

  return intents;
}

export function shouldIncludeSessionSnapshot(
  intents: Set<GuardianIntentCategory>,
  snapshot?: GuardianLiveContextSnapshot
): boolean {
  if (!snapshot) return false;
  if (snapshot.pendingAppeal || snapshot.attachment) return true;
  return (
    intents.has('focus') ||
    intents.has('appeal') ||
    intents.has('break') ||
    intents.has('rules')
  );
}

export function buildGuardianContextBlock(
  snapshot: GuardianLiveContextSnapshot,
  intents?: Set<GuardianIntentCategory>
): string {
  const lines: string[] = ['[Session State — internal reference only]'];

  const includeGoal =
    !intents ||
    intents.has('focus') ||
    intents.has('appeal') ||
    intents.has('break') ||
    Boolean(snapshot.goal);

  if (includeGoal) {
    if (snapshot.goal) {
      lines.push(`Goal: "${snapshot.goal}" (${snapshot.remainingMinutes ?? 0}m left)`);
    } else {
      lines.push('Goal: None');
    }
  }

  const posture =
    snapshot.mode === 'strict' ? 'Strict' : snapshot.mode === 'gentle' ? 'Gentle' : 'Balanced';
  lines.push(
    `Posture: ${posture} | Strict: ${snapshot.strictMode ? 'ON' : 'OFF'} | StayInControl: ${
      snapshot.stayInControl ? 'ON' : 'OFF'
    }`
  );

  if (snapshot.breakRemainingMinutes && snapshot.breakRemainingMinutes > 0) {
    lines.push(`Break: ${snapshot.breakRemainingMinutes}m left`);
  }
  if (snapshot.attachment) {
    lines.push(`Tag: ${snapshot.attachment.label} — ${snapshot.attachment.detail}`);
  }
  if (snapshot.pendingAppeal) {
    const a = snapshot.pendingAppeal;
    const excerpt = (a.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    lines.push(
      `[Pending Appeal] Domain: ${a.domain} | Title: "${(a.title || '').slice(0, 90)}" | URL: ${(
        a.url || ''
      ).slice(0, 180)} | Auto: ${a.autoTriggered ? 'yes' : 'no'}${
        a.reason ? ` | Flag: ${a.reason}` : ''
      }${excerpt ? ` | Excerpt: ${excerpt}` : ''}`
    );
  }
  return lines.join('\n');
}

const TOOL_EXAMPLES: Record<string, string> = {
  update_settings:
    '[[TOOL:{"name":"update_settings","args":{"settingId":"appearance-theme","value":"light"}}]]',
  search_settings: '[[TOOL:{"name":"search_settings","args":{"query":"theme"}}]]',
  start_focus_session:
    '[[TOOL:{"name":"start_focus_session","args":{"goal":"Study","durationMinutes":25}}]]',
  get_focus_status: '[[TOOL:{"name":"get_focus_status","args":{}}]]',
  get_usage_stats: '[[TOOL:{"name":"get_usage_stats","args":{"period":"today"}}]]',
  get_open_tabs: '[[TOOL:{"name":"get_open_tabs","args":{}}]]',
  get_blocking_rules: '[[TOOL:{"name":"get_blocking_rules","args":{}}]]',
  manage_site_rule:
    '[[TOOL:{"name":"manage_site_rule","args":{"operation":"block","target":"youtube.com"}}]]',
  allow_site:
    '[[TOOL:{"name":"allow_site","args":{"domain":"youtube.com","durationMinutes":10}}]]',
  grant_controlled_break:
    '[[TOOL:{"name":"grant_controlled_break","args":{"minutes":10,"reason":"Short rest"}}]]',
};

function pickToolExample(selectedTools: GuardianToolSpec[]): string {
  const preferredOrder = [
    'update_settings',
    'allow_site',
    'get_usage_stats',
    'get_open_tabs',
    'get_blocking_rules',
    'get_focus_status',
    'start_focus_session',
    'grant_controlled_break',
    'search_settings',
  ];
  for (const name of preferredOrder) {
    if (selectedTools.some((t) => t.name === name) && TOOL_EXAMPLES[name]) {
      return TOOL_EXAMPLES[name];
    }
  }
  const first = selectedTools[0];
  return TOOL_EXAMPLES[first.name] || `[[TOOL:{"name":"${first.name}","args":{}}]]`;
}

export function buildGuardianSystemPrompt(params: {
  intents: Set<GuardianIntentCategory>;
  selectedTools: GuardianToolSpec[];
  snapshot?: GuardianLiveContextSnapshot;
  includeLocalToolDirectiveSyntax: boolean;
  includeLiveSnapshot?: boolean;
}): string {
  const hasTools = params.selectedTools.length > 0;
  const sections: string[] = [hasTools ? CORE_TOOL_PROMPT : CORE_GENERAL_PROMPT];

  const moduleOrder: Array<Exclude<GuardianIntentCategory, 'general'>> = [
    'appeal',
    'rules',
    'tabs',
    'break',
    'focus',
    'stats',
    'settings',
  ];

  for (const cat of moduleOrder) {
    if (params.intents.has(cat)) {
      sections.push(MODULE_INSTRUCTIONS[cat]);
    }
  }

  if (params.includeLocalToolDirectiveSyntax && hasTools) {
    const toolList = params.selectedTools.map((t) => `- ${t.localSignature}`).join('\n');
    const example = pickToolExample(params.selectedTools);
    sections.push(
      `[Tools]\nOutput ONLY this tag first (no text before it):\n[[TOOL:{"name":"tool_name","args":{...}}]]\nExample: ${example}\nAvailable:\n${toolList}`
    );
  }

  if (params.includeLiveSnapshot && params.snapshot) {
    sections.push(buildGuardianContextBlock(params.snapshot, params.intents));
  }
  return sections.join('\n\n');
}

export function createLiveSnapshotFromEnv(
  env: GuardianToolEnv,
  mode: GuardianMode,
  attachment?: ContextAttachment
): GuardianLiveContextSnapshot {
  const now = env.now ? env.now() : Date.now();
  const gs = env.guardianSession;
  const fs = env.focusSession;

  let goal: string | null = null;
  let remainingMinutes: number | null = null;
  let strictMode = Boolean(env.settings?.strictMode);

  if (gs?.isActive && gs.endsAt > now) {
    goal = gs.goal;
    remainingMinutes = Math.max(0, Math.ceil((gs.endsAt - now) / 60_000));
    strictMode = Boolean(gs.strictMode ?? env.settings?.strictMode);
  } else if (fs?.isActive && !fs.isBreak && (!fs.endTime || fs.endTime > now)) {
    goal = (fs.task || '').trim() || 'Deep Work Focus';
    const endsAt = fs.endTime || now + Math.max(0, fs.remainingTime || 0) * 1000;
    remainingMinutes = Math.max(0, Math.ceil((endsAt - now) / 60_000));
    strictMode = Boolean(fs.strictMode ?? env.settings?.strictMode);
  }

  const breakEndsAt =
    gs?.breakUntil && gs.breakUntil > now
      ? gs.breakUntil
      : fs?.isActive && fs?.isBreak && fs.endTime && fs.endTime > now
      ? fs.endTime
      : null;

  return {
    goal,
    remainingMinutes,
    strictMode,
    stayInControl: Boolean(env.settings?.stayInControl),
    mode,
    breakRemainingMinutes: breakEndsAt ? Math.max(0, Math.ceil((breakEndsAt - now) / 60_000)) : 0,
    pendingAppeal: env.pendingAppeal ?? null,
    attachment,
  };
}
