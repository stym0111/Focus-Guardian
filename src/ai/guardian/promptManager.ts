import type { ContextAttachment, GuardianMode } from '../../components/guardian/types';
import type {
  GuardianIntentCategory,
  GuardianLiveContextSnapshot,
  GuardianToolEnv,
  GuardianToolSpec,
} from './types';

const CORE_SYSTEM_PROMPT = `You are Guardian AI, the focus companion inside Focus Guardian.
Be clear, concise, honest, and grounded in actual data.

Core Rules:
- Keep replies concise (2-4 short sentences unless the user asks for detail).
- Match the active posture: Balanced (practical, fair), Strict (firm against distractions), Gentle (supportive, calm).
- NEVER fabricate usage numbers, session states, or claim an action succeeded unless a tool confirmed ok=true.
- NEVER print raw JSON, tool syntax, [[TOOL:...]], or internal classifier codes (0, 1, 2, 3) to the user.
- For greetings or general focus advice, answer directly without calling tools.`;

const MODULE_INSTRUCTIONS: Record<Exclude<GuardianIntentCategory, 'general'>, string> = {
  focus: `[Focus Sessions]
- Use get_focus_status / get_focus_history to check active goals, time left, or past sessions.
- Use start_focus_session, extend_focus_session, update_focus_goal, or end_focus_session to manage sessions.
- If Strict Mode is active, do not bypass safeguards; if confirmation_required is returned, explain clearly and let the user confirm.`,

  stats: `[Usage Stats]
- Call get_usage_stats(period, domain?) or get_focus_history(period?) before citing usage numbers.
- Present totals, distracting time, short videos, or site details accurately and concisely; if data is empty, say so honestly.`,

  settings: `[Extension Settings]
- To explain what a setting does, use explain_setting or get_settings without changing anything.
- Only call update_settings when the user clearly asks to change a setting.
- If update_settings returns confirmation_required (e.g. turning off Strict Mode or SafeSearch), ask the user to confirm via the action card.`,

  appeal: `[Site Access & Appeals]
- For a pending appeal, weigh the user's stated reason against their active goal and posture/Strict Mode; if vague or missing, ask 1 concise clarifying question before deciding.
- Your decision is strictly ALLOW (allow_site, prefer time-boxed durationMinutes when temporary or exact URL) or BLOCK (block_site). Never ask the user to appeal elsewhere.
- If the user asks to block or allow a site by name without a domain/URL (e.g. "block instagram"), call get_open_tabs(query) first to find the matching open tab's domain/URL.`,

  tabs: `[Open & Focused Tabs]
- Call get_open_tabs() to inspect currently open Chrome tabs, their URLs/domains/titles, and which tab is currently focused (focusedTab / isFocused=true).
- Never guess which tab is focused or open without calling get_open_tabs() first.`,

  break: `[Controlled Break Policy]
- When the user asks for a break/relaxation (especially with Stay in Control ON), check get_usage_stats(period="today") and get_focus_status() first.
- Grant a reasonable bounded break (grant_controlled_break, e.g. 5-15 min) only if focus vs distraction time justifies it; otherwise encourage completing a short sprint first.`,
};

const INTENT_PATTERNS: Array<{ category: Exclude<GuardianIntentCategory, 'general'>; re: RegExp }> = [
  {
    category: 'tabs',
    re: /\b(tab|tabs|open|browser|window|url|urls|link|site|website|page|focused|active|current|watching|looking\s+at)\b/i,
  },
  {
    category: 'appeal',
    re: /\b(appeal|block|blocked|unblock|allow|exception|access|whitelist|justify|need\s+to\s+(use|open|check|watch)|youtube|reddit|twitter|x\.com|instagram|tiktok|facebook)\b/i,
  },
  {
    category: 'break',
    re: /\b(break|relax|rest|pause|chill|step away|stay in control|burnout|tired)\b/i,
  },
  {
    category: 'stats',
    re: /\b(stat|stats|usage|screen time|how much time|spent|today|this week|this month|yesterday|history|distract|short video|shorts|top site|most visited|brows)\b/i,
  },
  {
    category: 'focus',
    re: /\b(focus|deep work|pomodoro|sprint|session|timer|goal|remaining|time left|extend|start|end session|stop session|finish|task)\b/i,
  },
  {
    category: 'settings',
    re: /\b(setting|settings|strict\s*mode|safesearch|safe search|notification|sound|audio|voice|wake\s*hour|sleep\s*hour|allowlist|block all|inference|nano|cloud|model|theme|prefer|enable|disable|turn on|turn off|toggle|change my)\b/i,
  },
];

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
    intents.add('focus');
  }

  if (params.attachment?.intent === 'goal') {
    intents.add('focus');
  } else if (params.attachment?.intent === 'urgent') {
    intents.add('appeal');
    intents.add('focus');
    intents.add('break');
  } else if (params.attachment?.intent === 'site-context') {
    intents.add('stats');
    intents.add('focus');
  }

  for (const { category, re } of INTENT_PATTERNS) {
    if (re.test(text)) {
      intents.add(category);
    }
  }

  // Carry forward domain intents for short follow-ups (e.g. "yes", "make it 15 min", "for debugging auth")
  if (intents.size === 1 && text.length <= 120 && params.recentHistory?.length) {
    const recentText = params.recentHistory
      .slice(-2)
      .map((m) => m.text)
      .join(' ');
    for (const { category, re } of INTENT_PATTERNS) {
      if (re.test(recentText)) {
        intents.add(category);
      }
    }
  }

  // If user asks for a break with Stay in Control active, also expose stats so policy check works
  if (intents.has('break')) {
    intents.add('stats');
    intents.add('focus');
  }

  return intents;
}

export function buildGuardianContextBlock(snapshot: GuardianLiveContextSnapshot): string {
  const lines: string[] = ['[Live Session Context]'];
  if (snapshot.goal) {
    lines.push(
      `Active Goal: "${snapshot.goal}" (${snapshot.remainingMinutes ?? 0}m remaining)`
    );
  } else {
    lines.push('Active Goal: None running');
  }
  const posture =
    snapshot.mode === 'strict' ? 'Strict' : snapshot.mode === 'gentle' ? 'Gentle' : 'Balanced';
  lines.push(
    `Posture: ${posture} | Strict Mode: ${snapshot.strictMode ? 'ON' : 'OFF'} | Stay in Control: ${
      snapshot.stayInControl ? 'ON' : 'OFF'
    }`
  );
  if (snapshot.breakRemainingMinutes && snapshot.breakRemainingMinutes > 0) {
    lines.push(`Active Break: ${snapshot.breakRemainingMinutes}m left`);
  }
  if (snapshot.attachment) {
    lines.push(`User Context Tag: ${snapshot.attachment.label} — ${snapshot.attachment.detail}`);
  }
  if (snapshot.pendingAppeal) {
    const a = snapshot.pendingAppeal;
    const excerpt = (a.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    lines.push(
      `[Pending Appeal] Domain: ${a.domain} | Title: "${(a.title || '').slice(0, 100)}" | URL: ${
        a.url
      } | Auto-triggered: ${a.autoTriggered ? 'yes' : 'no'}${a.reason ? ` | Flag: ${a.reason}` : ''}${excerpt ? ` | Excerpt: ${excerpt}` : ''}`
    );
  }
  return lines.join('\n');
}

export function buildGuardianSystemPrompt(params: {
  intents: Set<GuardianIntentCategory>;
  selectedTools: GuardianToolSpec[];
  snapshot: GuardianLiveContextSnapshot;
  includeLocalToolDirectiveSyntax: boolean;
}): string {
  const sections: string[] = [CORE_SYSTEM_PROMPT];

  const moduleOrder: Array<Exclude<GuardianIntentCategory, 'general'>> = [
    'appeal',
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

  if (params.includeLocalToolDirectiveSyntax && params.selectedTools.length > 0) {
    const toolList = params.selectedTools.map((t) => `- ${t.localSignature}`).join('\n');
    sections.push(
      `[Tool Invocation (On-Device Fallback)]\nIf native function calling is unavailable, output each tool call on its own line in this exact format (it is stripped before display):\n[[TOOL:{"name":"tool_name","args":{}}]]\nTools:\n${toolList}`
    );
  }

  sections.push(buildGuardianContextBlock(params.snapshot));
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
