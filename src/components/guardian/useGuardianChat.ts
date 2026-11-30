import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ChatMessage,
  ChatThread,
  ContextAttachment,
  GuardianActionCard,
  GuardianMode,
  ActionCardStatus,
} from './types';

const STORAGE_KEY = 'focus_guardian_chat_threads_v1';

const createId = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function createInitialThreads(): ChatThread[] {
  const now = Date.now();
  const sampleThreadId = 'thread_welcome_sample';
  const freshThreadId = createId();

  return [
    {
      id: freshThreadId,
      title: 'New conversation',
      updatedAt: now,
      mode: 'balanced',
      messages: [],
    },
    {
      id: sampleThreadId,
      title: 'Deep work sprint planning',
      updatedAt: now - 1000 * 60 * 48,
      mode: 'balanced',
      pinnedGoal: 'Finish system design doc before 5 PM',
      messages: [
        {
          id: 'msg_sample_1',
          role: 'user',
          content:
            'I need to finish my system design document in the next 90 minutes, but I keep drifting to YouTube and X.',
          timestamp: now - 1000 * 60 * 50,
          status: 'complete',
        },
        {
          id: 'msg_sample_2',
          role: 'assistant',
          content:
            'Got it — protecting your next **90 minutes** for the system design document.\n\nHere is how I will adapt while you write:\n- Keep documentation, notes, and code references open without friction\n- Gently intercept social feeds and video homepages before they pull you off track\n- Allow quick technical lookups if you tell me what you are searching for',
          timestamp: now - 1000 * 60 * 49,
          status: 'complete',
          actionCard: {
            id: 'card_sample_1',
            kind: 'goal',
            title: '90-minute focus boundary',
            summary: 'Allow docs & research tabs; pause social and entertainment feeds.',
            meta: ['Balanced mode', '90 min', 'Goal active'],
            primaryLabel: 'Activate boundary',
            secondaryLabel: 'Dismiss',
            status: 'applied',
            goalText: 'Finish system design doc before 5 PM',
          },
        },
      ],
    },
  ];
}

function loadThreads(): ChatThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialThreads();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // Fallback to clean default state if storage is unreadable
  }
  return createInitialThreads();
}

function deriveThreadTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New conversation';
  return cleaned.length > 42 ? `${cleaned.slice(0, 42).trim()}…` : cleaned;
}

/**
 * Local UI preview responder.
 * Replace this single function with your real AI backend stream when integrating the backend.
 */
function buildPreviewReply(
  userText: string,
  mode: GuardianMode,
  attachment?: ContextAttachment
): { content: string; actionCard?: GuardianActionCard } {
  const lower = userText.toLowerCase();
  const modeLabel = mode === 'strict' ? 'Strict' : mode === 'gentle' ? 'Gentle' : 'Balanced';

  if (
    attachment?.intent === 'urgent' ||
    /\b(urgent|emergency|need|youtube|reddit|twitter|x\.com|minute|minutes|tutorial|debug|check)\b/.test(lower)
  ) {
    const domainMatch = lower.match(/\b(youtube|reddit|twitter|instagram|github|slack|gmail)\b/);
    const domain = domainMatch ? `${domainMatch[1]}.com` : 'requested site';
    const minsMatch = lower.match(/(\d+)\s*(min|minute|minutes)/);
    const mins = minsMatch ? Math.min(60, Math.max(2, Number(minsMatch[1]))) : 10;

    return {
      content: `Understood — that sounds purposeful rather than mindless scrolling.\n\nI can open a scoped **${mins}-minute pass** for **${domain}** tied to your current task. Once the window closes, I will nudge you back to your work without losing your tab context.`,
      actionCard: {
        id: createId(),
        kind: 'exception',
        title: `Temporary pass for ${domain}`,
        summary: `Scoped access for ${mins} minutes with a quiet check-in when time is up.`,
        meta: ['Intent verified', `${mins} min`, `${modeLabel} mode`],
        primaryLabel: 'Grant pass',
        secondaryLabel: 'Decline',
        status: 'pending',
      },
    };
  }

  if (
    attachment?.intent === 'goal' ||
    /\b(goal|working on|writing|study|thesis|focus|deep work|sprint|coding|project|build)\b/.test(lower)
  ) {
    const shortGoal = userText.length > 68 ? `${userText.slice(0, 68).trim()}…` : userText.trim();
    return {
      content: `I have noted your focus objective. While you work, I will evaluate new tabs against this intent instead of relying on rigid all-or-nothing rules.\n\n- **Relevant research & tools** remain accessible\n- **Low-intent feeds** trigger a calm pause asking if it serves your goal\n- You can tell me anytime if priorities shift`,
      actionCard: {
        id: createId(),
        kind: 'goal',
        title: 'Pin session focus goal',
        summary: shortGoal,
        meta: [`${modeLabel} mode`, 'Context-aware guard'],
        primaryLabel: 'Pin goal',
        secondaryLabel: 'Not now',
        status: 'pending',
        goalText: shortGoal,
      },
    };
  }

  if (
    attachment?.intent === 'site-context' ||
    /\b(distract|habit|pattern|review|today|usage|switching|tabs|procrastinat)\b/.test(lower)
  ) {
    return {
      content: `Frequent tab switching usually peaks during friction moments — right before starting a hard paragraph or waiting for a build.\n\nA few lightweight adjustments that help:\n1. **Name the next micro-step** before opening a new tab\n2. **Switch to ${mode === 'strict' ? 'Balanced' : 'Strict'} posture** for the next 25 minutes\n3. **Batch quick checks** into a single 5-minute break window\n\nWould you like me to hold your focus boundary for a short 25-minute reset?`,
      actionCard: {
        id: createId(),
        kind: 'session',
        title: '25-minute focus reset',
        summary: 'Pause distracting feeds and check in gently once the block finishes.',
        meta: ['25 min', `${modeLabel} mode`, 'Smart nudge'],
        primaryLabel: 'Start reset',
        secondaryLabel: 'Skip',
        status: 'pending',
      },
    };
  }

  return {
    content: `I am ready to help you stay aligned with what matters right now.\n\nYou can share your **current task**, ask for a **time-boxed exception** when something urgent comes up, or adjust how firmly I intervene using the posture control above. *(Preview UI — AI backend connection coming next.)*`,
  };
}

export function useGuardianChat() {
  const [threads, setThreads] = useState<ChatThread[]>(loadThreads);
  const [activeThreadId, setActiveThreadId] = useState<string>(() => {
    const initial = loadThreads();
    return initial[0]?.id ?? '';
  });
  const [isGenerating, setIsGenerating] = useState(false);

  const streamTimeoutRef = useRef<number | null>(null);
  const streamIntervalRef = useRef<number | null>(null);
  const activeGenerationRef = useRef<{ threadId: string; messageId: string } | null>(null);

  const clearStreamTimers = useCallback(() => {
    if (streamTimeoutRef.current !== null) {
      window.clearTimeout(streamTimeoutRef.current);
      streamTimeoutRef.current = null;
    }
    if (streamIntervalRef.current !== null) {
      window.clearInterval(streamIntervalRef.current);
      streamIntervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
    } catch {
      // Ignore quota errors
    }
  }, [threads]);

  useEffect(() => {
    return () => {
      clearStreamTimers();
    };
  }, [clearStreamTimers]);

  const activeThread = useMemo(() => {
    return threads.find((t) => t.id === activeThreadId) ?? threads[0];
  }, [threads, activeThreadId]);

  const stopGenerating = useCallback(() => {
    clearStreamTimers();
    const current = activeGenerationRef.current;
    if (current) {
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id !== current.threadId
            ? thread
            : {
                ...thread,
                messages: thread.messages.map((m) =>
                  m.id === current.messageId
                    ? {
                        ...m,
                        status: 'stopped',
                        content: m.content.trim() ? m.content : 'Response stopped.',
                      }
                    : m
                ),
              }
        )
      );
      activeGenerationRef.current = null;
    }
    setIsGenerating(false);
  }, [clearStreamTimers]);

  const streamAssistantReply = useCallback(
    (threadId: string, userText: string, mode: GuardianMode, attachment?: ContextAttachment) => {
      clearStreamTimers();

      const assistantId = createId();
      const { content: fullText, actionCard } = buildPreviewReply(userText, mode, attachment);

      const placeholderMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        status: 'streaming',
      };

      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                updatedAt: Date.now(),
                messages: [...thread.messages, placeholderMessage],
              }
            : thread
        )
      );

      setIsGenerating(true);
      activeGenerationRef.current = { threadId, messageId: assistantId };

      const tokens = fullText.split(/(\s+)/);
      let cursor = 0;

      // Short natural thinking pause before progressive text reveal
      streamTimeoutRef.current = window.setTimeout(() => {
        streamTimeoutRef.current = null;
        streamIntervalRef.current = window.setInterval(() => {
          cursor += 3;
          const nextSlice = tokens.slice(0, cursor).join('');
          const isDone = cursor >= tokens.length;

          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== threadId
                ? thread
                : {
                    ...thread,
                    updatedAt: Date.now(),
                    messages: thread.messages.map((m) =>
                      m.id === assistantId
                        ? {
                            ...m,
                            content: nextSlice,
                            status: isDone ? 'complete' : 'streaming',
                            actionCard: isDone ? actionCard : undefined,
                          }
                        : m
                    ),
                  }
            )
          );

          if (isDone) {
            clearStreamTimers();
            activeGenerationRef.current = null;
            setIsGenerating(false);
          }
        }, 28);
      }, 360);
    },
    [clearStreamTimers]
  );

  const sendMessage = useCallback(
    (rawText: string, attachment?: ContextAttachment) => {
      const content = rawText.trim();
      if (!content || isGenerating || !activeThread) return;

      const userMessage: ChatMessage = {
        id: createId(),
        role: 'user',
        content,
        timestamp: Date.now(),
        status: 'complete',
        contextAttachment: attachment,
      };

      const targetId = activeThread.id;
      const shouldUpdateTitle = activeThread.messages.length === 0;

      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === targetId
            ? {
                ...thread,
                title: shouldUpdateTitle ? deriveThreadTitle(content) : thread.title,
                updatedAt: Date.now(),
                messages: [...thread.messages, userMessage],
              }
            : thread
        )
      );

      streamAssistantReply(targetId, content, activeThread.mode, attachment);
    },
    [activeThread, isGenerating, streamAssistantReply]
  );

  const createNewThread = useCallback(() => {
    stopGenerating();
    // Reuse existing empty top thread if already clean
    const existingEmpty = threads.find((t) => t.messages.length === 0);
    if (existingEmpty) {
      setActiveThreadId(existingEmpty.id);
      return;
    }

    const nextThread: ChatThread = {
      id: createId(),
      title: 'New conversation',
      updatedAt: Date.now(),
      mode: activeThread?.mode ?? 'balanced',
      messages: [],
    };
    setThreads((prev) => [nextThread, ...prev]);
    setActiveThreadId(nextThread.id);
  }, [activeThread?.mode, stopGenerating, threads]);

  const selectThread = useCallback(
    (threadId: string) => {
      if (threadId === activeThread?.id) return;
      stopGenerating();
      setActiveThreadId(threadId);
    },
    [activeThread?.id, stopGenerating]
  );

  const deleteThread = useCallback(
    (threadId: string) => {
      if (activeThread?.id === threadId) {
        stopGenerating();
      }
      setThreads((prev) => {
        const remaining = prev.filter((t) => t.id !== threadId);
        if (remaining.length === 0) {
          const replacement: ChatThread = {
            id: createId(),
            title: 'New conversation',
            updatedAt: Date.now(),
            mode: 'balanced',
            messages: [],
          };
          setActiveThreadId(replacement.id);
          return [replacement];
        }
        if (activeThreadId === threadId) {
          setActiveThreadId(remaining[0].id);
        }
        return remaining;
      });
    },
    [activeThread?.id, activeThreadId, stopGenerating]
  );

  const setMode = useCallback(
    (mode: GuardianMode) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((thread) => (thread.id === activeThread.id ? { ...thread, mode } : thread))
      );
    },
    [activeThread]
  );

  const setPinnedGoal = useCallback(
    (goal: string | undefined) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === activeThread.id ? { ...thread, pinnedGoal: goal } : thread
        )
      );
    },
    [activeThread]
  );

  const updateActionCardStatus = useCallback(
    (messageId: string, status: ActionCardStatus) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((thread) => {
          if (thread.id !== activeThread.id) return thread;
          let updatedGoal = thread.pinnedGoal;
          const nextMessages = thread.messages.map((m) => {
            if (m.id !== messageId || !m.actionCard) return m;
            if (status === 'applied' && m.actionCard.goalText) {
              updatedGoal = m.actionCard.goalText;
            }
            return {
              ...m,
              actionCard: {
                ...m.actionCard,
                status,
              },
            };
          });
          return {
            ...thread,
            pinnedGoal: updatedGoal,
            messages: nextMessages,
          };
        })
      );
    },
    [activeThread]
  );

  const setMessageFeedback = useCallback(
    (messageId: string, feedback: 'up' | 'down' | null) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id !== activeThread.id
            ? thread
            : {
                ...thread,
                messages: thread.messages.map((m) =>
                  m.id === messageId
                    ? { ...m, feedback: m.feedback === feedback ? null : feedback }
                    : m
                ),
              }
        )
      );
    },
    [activeThread]
  );

  const regenerateLastReply = useCallback(() => {
    if (!activeThread || isGenerating) return;
    const messages = activeThread.messages;
    const lastUserIndex = [...messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIndex === -1) return;

    const actualUserIndex = messages.length - 1 - lastUserIndex;
    const lastUserMsg = messages[actualUserIndex];
    const trimmedMessages = messages.slice(0, actualUserIndex + 1);

    setThreads((prev) =>
      prev.map((thread) =>
        thread.id === activeThread.id
          ? { ...thread, messages: trimmedMessages, updatedAt: Date.now() }
          : thread
      )
    );

    streamAssistantReply(
      activeThread.id,
      lastUserMsg.content,
      activeThread.mode,
      lastUserMsg.contextAttachment
    );
  }, [activeThread, isGenerating, streamAssistantReply]);

  const editAndResendMessage = useCallback(
    (messageId: string, newContent: string) => {
      const cleaned = newContent.trim();
      if (!activeThread || !cleaned || isGenerating) return;

      const idx = activeThread.messages.findIndex((m) => m.id === messageId);
      if (idx === -1) return;

      const original = activeThread.messages[idx];
      const updatedUserMsg: ChatMessage = {
        ...original,
        content: cleaned,
        edited: true,
        timestamp: Date.now(),
      };

      const truncated = [...activeThread.messages.slice(0, idx), updatedUserMsg];

      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === activeThread.id
            ? {
                ...thread,
                title: idx === 0 ? deriveThreadTitle(cleaned) : thread.title,
                messages: truncated,
                updatedAt: Date.now(),
              }
            : thread
        )
      );

      streamAssistantReply(
        activeThread.id,
        cleaned,
        activeThread.mode,
        original.contextAttachment
      );
    },
    [activeThread, isGenerating, streamAssistantReply]
  );

  return {
    threads,
    activeThread,
    isGenerating,
    sendMessage,
    stopGenerating,
    createNewThread,
    selectThread,
    deleteThread,
    setMode,
    setPinnedGoal,
    updateActionCardStatus,
    setMessageFeedback,
    regenerateLastReply,
    editAndResendMessage,
  };
}
