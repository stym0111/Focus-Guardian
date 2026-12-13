import { IS_EXTENSION, STORAGE_KEYS } from '../../constants';
import type { ChatMessage, ChatThread } from '../../components/guardian/types';

const LOCAL_THREADS_KEY = 'focus_guardian_chat_threads_v1';
const LOCAL_ACTIVE_THREAD_KEY = 'focus_guardian_active_thread_v1';

export const MAX_RECENT_TURNS = 10;
export const MAX_PERSISTED_THREADS = 25;
export const MAX_PERSISTED_MESSAGES_PER_THREAD = 60;

export const createChatId = () =>
  `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function deriveThreadTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New conversation';
  return cleaned.length > 42 ? `${cleaned.slice(0, 42).trim()}…` : cleaned;
}

export function createDefaultStarterThread(): ChatThread {
  return {
    id: createChatId(),
    title: 'New conversation',
    updatedAt: Date.now(),
    mode: 'balanced',
    messages: [],
  };
}

/**
 * Starts a clean, empty active conversation while keeping non-empty prior
 * conversations accessible in history and deduplicating empty starter threads.
 */
export function activateFreshConversation(
  existingThreads: ChatThread[],
  preferredMode: ChatThread['mode'] = 'balanced'
): { threads: ChatThread[]; activeThreadId: string } {
  const nonEmpty = existingThreads.filter(
    (t) => t.messages.length > 0 || Boolean(t.pendingAppeal)
  );
  const reusableEmpty = existingThreads.find(
    (t) => t.messages.length === 0 && !t.pendingAppeal
  );
  const starter: ChatThread = reusableEmpty
    ? {
        ...reusableEmpty,
        title: 'New conversation',
        updatedAt: Date.now(),
        mode: preferredMode,
        pinnedGoal: undefined,
        rollingSummary: undefined,
        rollingSummaryCursorId: undefined,
      }
    : {
        ...createDefaultStarterThread(),
        mode: preferredMode,
      };

  const merged = [starter, ...nonEmpty].slice(0, MAX_PERSISTED_THREADS);
  return { threads: merged, activeThreadId: starter.id };
}

function sanitizeThreads(
  raw: unknown,
  activeStreamingMessageId?: string | null
): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is ChatThread =>
        Boolean(t) &&
        typeof t === 'object' &&
        typeof (t as any).id === 'string' &&
        Array.isArray((t as any).messages)
    )
    .filter((t) => t.id !== 'thread_welcome_sample')
    .slice(0, MAX_PERSISTED_THREADS)
    .map((t) => ({
      ...t,
      mode: t.mode === 'strict' || t.mode === 'gentle' ? t.mode : 'balanced',
      messages: t.messages
        .slice(-MAX_PERSISTED_MESSAGES_PER_THREAD)
        .map((m) => ({
          ...m,
          status:
            m.status === 'streaming' && m.id !== activeStreamingMessageId
              ? 'stopped'
              : m.status || 'complete',
        })),
    }));
}

export function loadThreadsSync(): { threads: ChatThread[]; activeThreadId: string } {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_THREADS_KEY) : null;
    const savedActive =
      typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_ACTIVE_THREAD_KEY) || '' : '';
    const parsed = raw ? sanitizeThreads(JSON.parse(raw)) : [];
    if (parsed.length > 0) {
      const validActive = parsed.some((t) => t.id === savedActive) ? savedActive : parsed[0].id;
      return { threads: parsed, activeThreadId: validActive };
    }
  } catch {
    // Fallback below
  }
  const starter = createDefaultStarterThread();
  return { threads: [starter], activeThreadId: starter.id };
}

export async function loadPersistedThreads(
  activeStreamingMessageId?: string | null
): Promise<{
  threads: ChatThread[];
  activeThreadId: string;
}> {
  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const res = await chrome.storage.local.get([
        STORAGE_KEYS.GUARDIAN_CHAT_THREADS,
        STORAGE_KEYS.GUARDIAN_ACTIVE_THREAD_ID,
      ]);
      const parsed = sanitizeThreads(
        res?.[STORAGE_KEYS.GUARDIAN_CHAT_THREADS],
        activeStreamingMessageId
      );
      if (parsed.length > 0) {
        const activeId = String(res?.[STORAGE_KEYS.GUARDIAN_ACTIVE_THREAD_ID] || '');
        const validActive = parsed.some((t) => t.id === activeId) ? activeId : parsed[0].id;
        return { threads: parsed, activeThreadId: validActive };
      }
    } catch {
      // Fallback to localStorage
    }
  }
  return loadThreadsSync();
}

export async function savePersistedThreads(
  threads: ChatThread[],
  activeThreadId: string,
  activeStreamingMessageId?: string | null
): Promise<void> {
  const sanitized = sanitizeThreads(threads, activeStreamingMessageId);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_THREADS_KEY, JSON.stringify(sanitized));
      localStorage.setItem(LOCAL_ACTIVE_THREAD_KEY, activeThreadId);
    }
  } catch {
    // Ignore localStorage quota errors
  }

  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.GUARDIAN_CHAT_THREADS]: sanitized,
        [STORAGE_KEYS.GUARDIAN_ACTIVE_THREAD_ID]: activeThreadId,
      });
    } catch {
      // Ignore chrome storage write errors
    }
  }
}

const MAX_ROLLING_SUMMARY_CHARS = 900;
const FILLER_MESSAGE_RE =
  /^(?:hi+|hello+|hey+|thanks?(?:\s+you)?|thx|ty|ok(?:ay)?|sure|got\s+it|done\.?|sounds\s+good)[!.\s]*$/i;

function compactSnippet(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen).trim();
  const lastSpace = sliced.lastIndexOf(' ');
  const boundary = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${boundary.trim()}…`;
}

function formatSummaryEntry(msg: ChatMessage): string | null {
  const clean = (msg.content || '').replace(/\s+/g, ' ').trim();
  const actions = Array.isArray(msg.toolActions) ? msg.toolActions.filter(Boolean) : [];
  if ((!clean && actions.length === 0) || msg.error) return null;
  if (actions.length === 0 && FILLER_MESSAGE_RE.test(clean)) return null;

  const prefix = msg.role === 'user' ? 'User' : 'Guardian';
  const body = clean ? compactSnippet(clean, 130) : '';
  const actionsSuffix =
    actions.length > 0 ? ` [Actions: ${compactSnippet(actions.join('; '), 90)}]` : '';
  return `${prefix}: ${body}${actionsSuffix}`.trim();
}

function trimSummaryItemsToBudget(items: string[], maxChars: number): string | undefined {
  const cleanItems = items.map((s) => s.trim()).filter(Boolean);
  if (cleanItems.length === 0) return undefined;

  const full = cleanItems.join(' | ');
  if (full.length <= maxChars) return full;

  // Always anchor the first item (initial goal/context) and pack newest items from the end
  const anchor = cleanItems[0];
  if (cleanItems.length === 1) {
    return compactSnippet(anchor, maxChars);
  }

  const tail: string[] = [];
  let used = anchor.length;
  for (let i = cleanItems.length - 1; i >= 1; i--) {
    const item = cleanItems[i];
    const addedLen = item.length + 3; // " | "
    if (used + addedLen > maxChars) {
      break;
    }
    tail.unshift(item);
    used += addedLen;
  }

  return tail.length > 0 ? `${anchor} | ${tail.join(' | ')}` : compactSnippet(anchor, maxChars);
}

/**
 * Compresses older messages outside the active window into a compact, non-duplicating
 * rolling summary so on-device Nano and cloud prompts stay bounded without losing key context.
 */
export function buildRollingSummary(
  olderMessages: ChatMessage[],
  previousSummary?: string
): string | undefined {
  if (olderMessages.length === 0) return previousSummary;

  const items: string[] = [];
  if (previousSummary && previousSummary.trim()) {
    for (const part of previousSummary.split(' | ')) {
      const trimmed = part.trim();
      if (trimmed) items.push(trimmed);
    }
  }

  for (const msg of olderMessages) {
    const entry = formatSummaryEntry(msg);
    if (entry && items[items.length - 1] !== entry) {
      items.push(entry);
    }
  }

  return trimSummaryItemsToBudget(items, MAX_ROLLING_SUMMARY_CHARS);
}

/**
 * Prepares bounded conversation turns + deduplicated rolling summary for model input.
 */
export function buildModelConversationWindow(
  messages: ChatMessage[],
  existingSummary?: string,
  maxRecent: number = MAX_RECENT_TURNS,
  existingCursorId?: string
): {
  recentHistory: Array<{ role: 'user' | 'assistant'; text: string; toolActions?: string[] }>;
  rollingSummary?: string;
  nextRollingSummaryCursorId?: string;
} {
  const usable = messages.filter(
    (m) => m.status !== 'streaming' && !m.error && Boolean((m.content || '').trim())
  );

  const mapTurn = (m: ChatMessage) => ({
    role: m.role,
    text: m.content.trim(),
    ...(m.toolActions?.length ? { toolActions: m.toolActions } : {}),
  });

  if (usable.length <= maxRecent) {
    return {
      recentHistory: usable.map(mapTurn),
      rollingSummary: undefined,
      nextRollingSummaryCursorId: undefined,
    };
  }

  const cutoff = usable.length - maxRecent;
  const older = usable.slice(0, cutoff);
  const recent = usable.slice(cutoff);
  const newestOlderId = older[older.length - 1]?.id;

  let nextSummary: string | undefined;
  if (existingSummary && existingCursorId) {
    const cursorIdx = older.findIndex((m) => m.id === existingCursorId);
    if (cursorIdx !== -1) {
      const newlyEvicted = older.slice(cursorIdx + 1);
      nextSummary =
        newlyEvicted.length === 0
          ? existingSummary
          : buildRollingSummary(newlyEvicted, existingSummary);
    } else {
      // Regenerate/edit rolled back before cursor or legacy gap -> rebuild cleanly without duplication
      nextSummary = buildRollingSummary(older, undefined);
    }
  } else {
    // First-time summarization or legacy thread without cursor -> rebuild cleanly without duplication
    nextSummary = buildRollingSummary(older, undefined);
  }

  return {
    recentHistory: recent.map(mapTurn),
    rollingSummary: nextSummary,
    nextRollingSummaryCursorId: newestOlderId,
  };
}
