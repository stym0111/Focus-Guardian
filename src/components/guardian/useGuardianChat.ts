import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useAppContext } from '../../contexts/AppContext';
import { useTranslation } from '../../contexts/I18nContext';
import { IS_EXTENSION, SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../../constants';
import { dbService } from '../../services/db';
import {
  activateFreshConversation,
  createChatId,
  createDefaultStarterThread,
  deriveThreadTitle,
  guardianAIService,
  loadPersistedThreads,
  loadThreadsSync,
  queryChromeOpenTabsFallback,
  savePersistedThreads,
  type GuardianToolEnv,
} from '../../ai/guardian';
import { formatFriendlyAIError, normalizeInferencePreference } from '../../ai';
import type {
  FocusSession,
  GuardianAppealContext,
  GuardianGoalSession,
  Settings,
} from '../../types';
import type {
  ActionCardStatus,
  ChatMessage,
  ChatThread,
  ContextAttachment,
  GuardianMode,
} from './types';

let hasInitializedSidepanelChatSession = false;
let lastSeenActiveSessionId: string | null = null;

function resolveActiveSessionId(
  gs: GuardianGoalSession | null | undefined,
  fs: FocusSession | null | undefined,
  now: number = Date.now()
): string | null {
  if (gs?.isActive && gs.endsAt > now) {
    return gs.id;
  }
  if (fs?.isActive && !fs.isBreak && (!fs.endTime || fs.endTime > now)) {
    return fs.sessionId || `fs_${fs.startTime || 0}`;
  }
  return null;
}

function sendRuntimeMessageSafe<T = any>(payload: Record<string, any>): Promise<T | null> {
  if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime?.lastError) {
          resolve(null);
        } else {
          resolve((response as T) ?? null);
        }
      });
    } catch {
      resolve(null);
    }
  });
}

// Uses shared formatFriendlyAIError from ../../ai

export function useGuardianChat() {
  const { language, setLanguage } = useTranslation();
  const {
    sites = [],
    history = [],
    focusHistory = [],
    rules = [],
    settings = null,
    updateSettings: appUpdateSettings,
    focusSession = null,
    setFocusSession,
    breakDuration = 5 * 60,
    setBreakDuration,
    customSounds = [],
    user = null,
    userProfile = null,
    resetSession,
  } = useAppContext() as any;

  const initialData = useMemo(() => {
    const syncData = loadThreadsSync();
    if (!IS_EXTENSION && !hasInitializedSidepanelChatSession) {
      return activateFreshConversation(
        syncData.threads,
        settings?.strictMode ? 'strict' : 'balanced'
      );
    }
    return syncData;
  }, []);
  const [threads, setThreads] = useState<ChatThread[]>(initialData.threads);
  const [activeThreadId, setActiveThreadId] = useState<string>(initialData.activeThreadId);
  const [isGenerating, setIsGenerating] = useState(false);

  const [guardianSession, setGuardianSession] = useState<GuardianGoalSession | null>(null);
  const [pendingAppeal, setPendingAppeal] = useState<GuardianAppealContext | null>(null);

  const threadsRef = useRef<ChatThread[]>(threads);
  threadsRef.current = threads;

  const activeThreadIdRef = useRef<string>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeGenerationRef = useRef<{ threadId: string; messageId: string } | null>(null);
  const lastHandledAppealTsRef = useRef<number>(0);
  const hasHydratedRef = useRef<boolean>(false);
  const startingSessionViaChatRef = useRef<boolean>(false);
  const skipNextAutoPersistRef = useRef<boolean>(false);

  const clearGlobalPendingAppeal = useCallback(() => {
    setPendingAppeal(null);
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local
        .set({ [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null })
        .catch(() => {});
    }
  }, []);

  const injectPendingAppealPrompt = useCallback((appeal: GuardianAppealContext | null) => {
    if (!appeal) return;
    const reqTs = Number(appeal.requestedAt) || Date.now();
    if (reqTs <= lastHandledAppealTsRef.current) return;
    lastHandledAppealTsRef.current = reqTs;

    setPendingAppeal(appeal);

    setThreads((prev) => {
      // Avoid duplicating if already present in any thread
      const alreadyExists = prev.some(
        (t) => t.pendingAppeal?.requestedAt === appeal.requestedAt && t.pendingAppeal?.url === appeal.url
      );
      if (alreadyExists) return prev;

      const currentActive =
        prev.find((t) => t.id === activeThreadIdRef.current) ?? prev[0];
      const introMessage: ChatMessage = {
        id: createChatId(),
        role: 'assistant',
        content: guardianAIService.formatAppealPromptMessage(appeal),
        timestamp: Date.now(),
        status: 'complete',
      };

      // Reuse an empty active thread or create a dedicated appeal thread cleanly
      if (currentActive && currentActive.messages.length === 0) {
        const updated: ChatThread = {
          ...currentActive,
          title: `Appeal: ${appeal.domain}`,
          updatedAt: Date.now(),
          pinnedGoal: appeal.goal || currentActive.pinnedGoal,
          pendingAppeal: appeal,
          messages: [introMessage],
        };
        return prev.map((t) => (t.id === updated.id ? updated : t));
      }

      const appealThread: ChatThread = {
        id: createChatId(),
        title: `Appeal: ${appeal.domain}`,
        updatedAt: Date.now(),
        mode: currentActive?.mode ?? (settings?.strictMode ? 'strict' : 'balanced'),
        pinnedGoal: appeal.goal || currentActive?.pinnedGoal,
        pendingAppeal: appeal,
        messages: [introMessage],
      };
      setActiveThreadId(appealThread.id);
      return [appealThread, ...prev];
    });
  }, [settings?.strictMode]);

  // Hydrate persisted threads & live extension state sequentially to prevent appeal injection races
  useEffect(() => {
    let mounted = true;

    const init = async () => {
      const sessionMeta =
        IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.session?.get
          ? await chrome.storage.session
              .get([
                SESSION_STORAGE_KEYS.GUARDIAN_CHAT_ACTIVE_TURN,
                SESSION_STORAGE_KEYS.GUARDIAN_CHAT_LAST_BG_ACTIVITY_AT,
              ])
              .catch(() => null)
          : null;
      const activeBgTurn = (sessionMeta?.[SESSION_STORAGE_KEYS.GUARDIAN_CHAT_ACTIVE_TURN] ||
        null) as { threadId: string; messageId: string; startedAt: number } | null;
      const lastBgActivityAt = Number(
        sessionMeta?.[SESSION_STORAGE_KEYS.GUARDIAN_CHAT_LAST_BG_ACTIVITY_AT] || 0
      );

      const [{ threads: loaded, activeThreadId: loadedActiveId }, storageRes] = await Promise.all([
        loadPersistedThreads(activeBgTurn?.messageId || null),
        IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local
          ? chrome.storage.local.get([
              STORAGE_KEYS.GUARDIAN_SESSION,
              STORAGE_KEYS.GUARDIAN_PENDING_APPEAL,
              STORAGE_KEYS.FOCUS_SESSION,
              STORAGE_KEYS.SETTINGS,
            ])
          : Promise.resolve(null),
      ]);
      if (!mounted) return;
      hasHydratedRef.current = true;

      for (const t of loaded) {
        if (t.pendingAppeal?.requestedAt) {
          lastHandledAppealTsRef.current = Math.max(
            lastHandledAppealTsRef.current,
            Number(t.pendingAppeal.requestedAt)
          );
        }
      }

      const gs = (storageRes?.[STORAGE_KEYS.GUARDIAN_SESSION] as GuardianGoalSession) || null;
      const fs = (storageRes?.[STORAGE_KEYS.FOCUS_SESSION] as FocusSession) || focusSession || null;
      if (gs) {
        setGuardianSession(gs);
      }

      const currentSessionId = resolveActiveSessionId(gs, fs);
      const loadedActiveThread = loaded.find((t) => t.id === loadedActiveId) ?? loaded[0];
      const activeHasMessages = Boolean(loadedActiveThread && loadedActiveThread.messages.length > 0);
      const sessionChanged =
        currentSessionId !== null &&
        currentSessionId !== lastSeenActiveSessionId &&
        activeHasMessages;

      const hasRecentOrActiveBgTurn = Boolean(
        activeBgTurn ||
          (lastBgActivityAt > 0 && Date.now() - lastBgActivityAt < 30 * 60_000 && activeHasMessages)
      );

      const shouldStartFresh =
        !hasRecentOrActiveBgTurn && (!hasInitializedSidepanelChatSession || sessionChanged);
      hasInitializedSidepanelChatSession = true;
      lastSeenActiveSessionId = currentSessionId;

      if (shouldStartFresh) {
        const storedStrict = Boolean(
          (storageRes?.[STORAGE_KEYS.SETTINGS] as Settings | undefined)?.strictMode ??
            settings?.strictMode
        );
        const preferredMode: GuardianMode = storedStrict ? 'strict' : 'balanced';
        const fresh = activateFreshConversation(loaded, preferredMode);
        setThreads(fresh.threads);
        setActiveThreadId(fresh.activeThreadId);
      } else {
        if (IS_EXTENSION) {
          skipNextAutoPersistRef.current = true;
        }
        setThreads(loaded);
        setActiveThreadId(activeBgTurn?.threadId || loadedActiveId);
      }

      if (activeBgTurn) {
        activeGenerationRef.current = {
          threadId: activeBgTurn.threadId,
          messageId: activeBgTurn.messageId,
        };
        setIsGenerating(true);
      } else {
        activeGenerationRef.current = null;
        setIsGenerating(false);
      }

      const pending = storageRes?.[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL] as
        | GuardianAppealContext
        | undefined;
      if (pending && Date.now() - Number(pending.requestedAt || 0) < 600_000) {
        injectPendingAppealPrompt(pending);
      }
    };

    void init();

    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {

      const handleStorageChanged = (changes: Record<string, any>, areaName?: string) => {
        if (areaName && areaName !== 'local') return;
        if (changes[STORAGE_KEYS.GUARDIAN_SESSION]) {
          const nextSession =
            (changes[STORAGE_KEYS.GUARDIAN_SESSION].newValue as GuardianGoalSession) || null;
          setGuardianSession(nextSession);

          const nextId = resolveActiveSessionId(nextSession, null);
          if (nextId && nextId !== lastSeenActiveSessionId) {
            const initiatedByChat = startingSessionViaChatRef.current;
            lastSeenActiveSessionId = nextId;
            if (!initiatedByChat && !activeGenerationRef.current) {
              const current =
                threadsRef.current.find((t) => t.id === activeThreadIdRef.current) ??
                threadsRef.current[0];
              if (current && current.messages.length > 0 && !current.pendingAppeal) {
                const fresh = activateFreshConversation(
                  threadsRef.current,
                  settings?.strictMode ? 'strict' : current.mode
                );
                setThreads(fresh.threads);
                setActiveThreadId(fresh.activeThreadId);
              }
            }
          }
        }
        if (changes[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]) {
          const nextAppeal =
            (changes[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL].newValue as GuardianAppealContext) ||
            null;
          setPendingAppeal(nextAppeal);
          if (nextAppeal) {
            injectPendingAppealPrompt(nextAppeal);
          }
        }
      };

      const handleRuntimeMessage = (msg: any) => {
        if (msg?.type === 'NAVIGATE_GUARDIAN_APPEAL' && msg.appeal) {
          injectPendingAppealPrompt(msg.appeal as GuardianAppealContext);
          return;
        }
        if (msg?.type === 'GUARDIAN_CHAT_STREAM_UPDATE' && msg.threadId && msg.messageId) {
          skipNextAutoPersistRef.current = true;
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== msg.threadId
                ? thread
                : {
                    ...thread,
                    updatedAt: Date.now(),
                    messages: thread.messages.map((m) =>
                      m.id === msg.messageId
                        ? {
                            ...m,
                            content: msg.content || '',
                            status: 'streaming',
                            toolStatus: msg.content ? undefined : msg.toolStatus ?? m.toolStatus,
                          }
                        : m
                    ),
                  }
            )
          );
          return;
        }
        if (msg?.type === 'GUARDIAN_CHAT_TURN_FINISHED' && msg.threadId && msg.messageId) {
          skipNextAutoPersistRef.current = true;
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== msg.threadId
                ? thread
                : {
                    ...thread,
                    updatedAt: Date.now(),
                    ...('nextRollingSummary' in msg
                      ? { rollingSummary: msg.nextRollingSummary }
                      : {}),
                    ...('nextRollingSummaryCursorId' in msg
                      ? { rollingSummaryCursorId: msg.nextRollingSummaryCursorId }
                      : {}),
                    pendingAppeal: msg.appealResolved ? null : thread.pendingAppeal,
                    messages: thread.messages.map((m) =>
                      m.id === msg.messageId
                        ? {
                            ...m,
                            content: msg.content ?? m.content,
                            status: msg.status || 'complete',
                            toolStatus: undefined,
                            source: msg.source ?? m.source,
                            fallbackUsed: msg.fallbackUsed ?? m.fallbackUsed,
                            fallbackReason: msg.fallbackReason ?? m.fallbackReason,
                            actionCard: msg.actionCard ?? m.actionCard,
                            settingWidgets: msg.settingWidgets ?? m.settingWidgets,
                            toolActions: msg.toolActions ?? m.toolActions,
                            error: Boolean(msg.error),
                            errorCode: msg.errorCode,
                            onDeviceStatus: msg.onDeviceStatus,
                          }
                        : m
                    ),
                  }
            )
          );
          if (activeGenerationRef.current?.messageId === msg.messageId) {
            activeGenerationRef.current = null;
          }
          setIsGenerating(false);
          return;
        }
        if (msg?.type === 'GUARDIAN_CHAT_ACTION_CONFIRMED' && msg.threadId && msg.messageId) {
          skipNextAutoPersistRef.current = true;
          setThreads((prev) =>
            prev.map((thread) => {
              if (thread.id !== msg.threadId) return thread;
              const alreadyHasFollowUp =
                msg.followUpMessage &&
                thread.messages.some((m) => m.id === msg.followUpMessage.id);
              return {
                ...thread,
                updatedAt: Date.now(),
                messages: [
                  ...thread.messages.map((m) =>
                    m.id === msg.messageId && m.actionCard
                      ? {
                          ...m,
                          actionCard: {
                            ...m.actionCard,
                            status: msg.ok ? ('applied' as const) : ('failed' as const),
                            errorMessage: msg.ok
                              ? undefined
                              : msg.error || 'Could not apply that change.',
                          },
                        }
                      : m
                  ),
                  ...(msg.followUpMessage && !alreadyHasFollowUp ? [msg.followUpMessage] : []),
                ],
              };
            })
          );
        }
      };

      chrome.storage.onChanged?.addListener(handleStorageChanged);
      chrome.runtime.onMessage?.addListener(handleRuntimeMessage);

      return () => {
        mounted = false;
        chrome.storage.onChanged?.removeListener(handleStorageChanged);
        chrome.runtime.onMessage?.removeListener(handleRuntimeMessage);
      };
    }

    return () => {
      mounted = false;
    };
  }, [injectPendingAppealPrompt]);

  // Persist thread changes cleanly (background owns storage during/after turns in extension mode)
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    if (IS_EXTENSION && isGenerating) return;
    if (IS_EXTENSION && skipNextAutoPersistRef.current) {
      skipNextAutoPersistRef.current = false;
      return;
    }
    const delay = isGenerating ? 450 : 60;
    const timer = window.setTimeout(() => {
      void savePersistedThreads(threads, activeThreadId);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [threads, activeThreadId, isGenerating]);

  const activeThread = useMemo(() => {
    return threads.find((t) => t.id === activeThreadId) ?? threads[0];
  }, [threads, activeThreadId]);

  const buildToolEnv = useCallback(
    (threadMode: GuardianMode, threadAppeal?: GuardianAppealContext | null): GuardianToolEnv => {
      const effectiveAppeal = threadAppeal ?? pendingAppeal;

      const env: GuardianToolEnv = {
        mode: threadMode,
        sites,
        history,
        focusHistory,
        rules,
        settings,
        focusSession,
        breakDuration: settings?.shortBreakDuration ?? breakDuration ?? 5 * 60,
        language,
        customSounds,
        user: user
          ? { uid: user.uid, email: user.email, displayName: user.displayName }
          : null,
        userProfile,
        guardianSession,
        pendingAppeal: effectiveAppeal,
        getOpenTabs: queryChromeOpenTabsFallback,
        getCategory: (domain: string) => dbService.getCategory(domain),
        updateSettings: async (patches: Partial<Settings>) => {
          env.settings = { ...(env.settings || {}), ...patches } as Settings;
          appUpdateSettings(patches);
          if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
            const current = await dbService.getSettings();
            await chrome.storage.local.set({
              [STORAGE_KEYS.SETTINGS]: { ...current, ...patches },
            });
          }
        },
        updateLanguage: async (lang: string) => {
          env.language = lang;
          setLanguage(lang as any);
        },
        updateWorkDuration: async (minutes: number) => {
          const duration = Math.max(1, Math.min(720, minutes)) * 60;
          setFocusSession?.((prev: FocusSession) => {
            const inProgress = prev.isActive || prev.remainingTime < prev.duration;
            const next = {
              ...prev,
              duration,
              remainingTime: inProgress ? prev.remainingTime : duration,
            };
            env.focusSession = next;
            return next;
          });
        },
        updateShortBreakDuration: async (minutes: number) => {
          const duration = Math.max(1, Math.min(720, minutes)) * 60;
          env.breakDuration = duration;
          setBreakDuration?.(duration);
          await env.updateSettings({ shortBreakDuration: duration });
        },
        onStartGuardianSession: async (
          goal: string,
          durationMinutes: number,
          strictMode: boolean
        ) => {
          if (IS_EXTENSION) {
            startingSessionViaChatRef.current = true;
            try {
              const res = await sendRuntimeMessageSafe<{ session?: GuardianGoalSession }>({
                type: 'START_GUARDIAN_SESSION',
                goal,
                durationMinutes,
                strictMode,
              });
              if (res?.session) {
                lastSeenActiveSessionId = res.session.id;
                setGuardianSession(res.session);
              }
            } finally {
              startingSessionViaChatRef.current = false;
            }
          } else {
            const now = Date.now();
            const durationSec = durationMinutes * 60;
            const endsAt = now + durationSec * 1000;
            const nextGuardian: GuardianGoalSession = {
              id: `gs_${now}`,
              goal,
              durationMinutes,
              startedAt: now,
              endsAt,
              strictMode,
              isActive: true,
              breakUntil: null,
            };
            const nextFocus: FocusSession = {
              isActive: true,
              startTime: now,
              endTime: endsAt,
              duration: durationSec,
              remainingTime: durationSec,
              mode: 'Focus',
              isBreak: false,
              sessionId: nextGuardian.id,
              task: goal,
              strictMode,
            };
            lastSeenActiveSessionId = nextGuardian.id;
            setGuardianSession(nextGuardian);
            setFocusSession?.(nextFocus);
            await dbService.saveFocusHistory({
              id: nextGuardian.id,
              startTime: now,
              duration: 0,
              targetDuration: durationSec,
              mode: 'Focus',
              completed: false,
              task: goal,
            });
          }
        },
        onEndGuardianSession: async () => {
          if (IS_EXTENSION) {
            await sendRuntimeMessageSafe({ type: 'END_GUARDIAN_SESSION' });
          }
          setGuardianSession((prev) =>
            prev ? { ...prev, isActive: false, breakUntil: null } : null
          );
          if (focusSession?.isActive) {
            await resetSession?.();
          }
        },
        onExtendGuardianSession: async (additionalMinutes: number) => {
          if (IS_EXTENSION) {
            const res = await sendRuntimeMessageSafe<{ session?: GuardianGoalSession }>({
              type: 'EXTEND_GUARDIAN_SESSION',
              minutes: additionalMinutes,
            });
            if (res?.session) {
              setGuardianSession(res.session);
            }
          } else {
            const addMs = additionalMinutes * 60_000;
            setGuardianSession((prev) =>
              prev
                ? {
                    ...prev,
                    endsAt: Math.max(Date.now(), prev.endsAt) + addMs,
                    durationMinutes: prev.durationMinutes + additionalMinutes,
                  }
                : null
            );
            setFocusSession?.((prev: FocusSession) => ({
              ...prev,
              duration: prev.duration + additionalMinutes * 60,
              remainingTime: prev.remainingTime + additionalMinutes * 60,
              endTime: (prev.endTime || Date.now()) + addMs,
            }));
          }
        },
        onUpdateGuardianGoal: async (newGoal: string) => {
          if (IS_EXTENSION) {
            const res = await sendRuntimeMessageSafe<{ session?: GuardianGoalSession }>({
              type: 'UPDATE_GUARDIAN_GOAL',
              goal: newGoal,
            });
            if (res?.session) {
              setGuardianSession(res.session);
            }
          } else {
            setGuardianSession((prev) => (prev ? { ...prev, goal: newGoal } : null));
            setFocusSession?.((prev: FocusSession) => ({ ...prev, task: newGoal }));
          }
          setThreads((prev) =>
            prev.map((t) =>
              t.id === activeThreadIdRef.current ? { ...t, pinnedGoal: newGoal } : t
            )
          );
        },
        onGrantBreak: async (minutes: number, reason: string) => {
          const breakUntil = Date.now() + minutes * 60_000;
          if (IS_EXTENSION) {
            await sendRuntimeMessageSafe({
              type: 'GRANT_GUARDIAN_BREAK',
              minutes,
              reason,
            });
          }
          setGuardianSession((prev) => (prev ? { ...prev, breakUntil } : prev));
          setPendingAppeal(null);
        },
        onOverrideSite: async (
          domain: string,
          url: string | undefined,
          allow: boolean,
          durationMinutes?: number,
          reason?: string
        ) => {
          if (IS_EXTENSION) {
            const res = await sendRuntimeMessageSafe<{ ok?: boolean; error?: string }>({
              type: 'GUARDIAN_OVERRIDE_VERDICT',
              domain,
              url,
              allow,
              durationMinutes,
              reason,
            });
            if (res && res.ok === false) {
              throw new Error(res.error || 'Could not apply site override.');
            }
          }
        },
        onResolveAppeal: async () => {
          setPendingAppeal(null);
          if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
            await chrome.storage.local
              .set({ [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null })
              .catch(() => {});
          }
          setThreads((prev) =>
            prev.map((t) =>
              t.id === activeThreadIdRef.current ? { ...t, pendingAppeal: null } : t
            )
          );
        },
      };
      return env;
    },
    [
      appUpdateSettings,
      breakDuration,
      customSounds,
      focusHistory,
      focusSession,
      guardianSession,
      history,
      language,
      pendingAppeal,
      resetSession,
      rules,
      setBreakDuration,
      setFocusSession,
      setLanguage,
      settings,
      sites,
      user,
      userProfile,
    ]
  );

  const stopGenerating = useCallback(() => {
    const current = activeGenerationRef.current;
    if (IS_EXTENSION) {
      if (current) {
        skipNextAutoPersistRef.current = true;
      }
      void sendRuntimeMessageSafe({
        type: 'GUARDIAN_CHAT_STOP_TURN',
        threadId: current?.threadId,
      });
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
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
  }, []);

  const streamAssistantReply = useCallback(
    async (
      threadId: string,
      messagesBeforeTurn: ChatMessage[],
      rollingSummary: string | undefined,
      userText: string,
      mode: GuardianMode,
      threadAppeal: GuardianAppealContext | null | undefined,
      attachment?: ContextAttachment,
      threadsSnapshotOverride?: ChatThread[],
      rollingSummaryCursorId?: string,
      pinnedGoal?: string
    ) => {
      const assistantId = createChatId();
      const placeholderMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        status: 'streaming',
      };

      const baseThreads = threadsSnapshotOverride ?? threadsRef.current;
      const nextThreadsSnapshot = baseThreads.map((thread) =>
        thread.id === threadId
          ? {
              ...thread,
              updatedAt: Date.now(),
              messages: [...thread.messages, placeholderMessage],
            }
          : thread
      );

      setThreads(nextThreadsSnapshot);
      setIsGenerating(true);
      activeGenerationRef.current = { threadId, messageId: assistantId };

      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        const res = await sendRuntimeMessageSafe<{ ok?: boolean }>({
          type: 'GUARDIAN_CHAT_START_TURN',
          payload: {
            threadsSnapshot: nextThreadsSnapshot,
            activeThreadId: activeThreadIdRef.current || threadId,
            threadId,
            assistantMessageId: assistantId,
            messagesBeforeTurn,
            rollingSummary,
            rollingSummaryCursorId,
            pinnedGoal,
            userMessage: userText,
            mode,
            pendingAppeal: threadAppeal,
            attachment,
          },
        });
        if (res?.ok) {
          return;
        }
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const env = buildToolEnv(mode, threadAppeal);

      try {
        const result = await guardianAIService.sendMessageStream({
          messagesBeforeTurn,
          rollingSummary,
          rollingSummaryCursorId,
          pinnedGoal,
          userMessage: userText,
          mode,
          attachment,
          env,
          inferenceMode: normalizeInferencePreference(settings?.aiInferenceMode),
          cloudModel: settings?.aiCloudModel,
          signal: controller.signal,
          onToolStatus: (statusText) => {
            if (controller.signal.aborted) return;
            setThreads((prev) =>
              prev.map((thread) =>
                thread.id !== threadId
                  ? thread
                  : {
                      ...thread,
                      messages: thread.messages.map((m) =>
                        m.id === assistantId && !m.content
                          ? { ...m, toolStatus: statusText }
                          : m
                      ),
                    }
              )
            );
          },
          onTextUpdate: (visibleText) => {
            if (controller.signal.aborted) return;
            setThreads((prev) =>
              prev.map((thread) =>
                thread.id !== threadId
                  ? thread
                  : {
                      ...thread,
                      updatedAt: Date.now(),
                      messages: thread.messages.map((m) =>
                        m.id === assistantId
                          ? { ...m, content: visibleText, status: 'streaming', toolStatus: undefined }
                          : m
                      ),
                    }
              )
            );
          },
        });

        if (controller.signal.aborted || result.aborted) {
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id !== threadId
                ? thread
                : {
                    ...thread,
                    messages: thread.messages.map((m) =>
                      m.id === assistantId
                        ? {
                            ...m,
                            status: 'stopped',
                            content: result.text || m.content || 'Response stopped.',
                          }
                        : m
                    ),
                  }
            )
          );
          return;
        }

        setThreads((prev) =>
          prev.map((thread) =>
            thread.id !== threadId
              ? thread
              : {
                  ...thread,
                  updatedAt: Date.now(),
                  rollingSummary: result.nextRollingSummary,
                  rollingSummaryCursorId: result.nextRollingSummaryCursorId,
                  pendingAppeal: result.appealResolved ? null : thread.pendingAppeal,
                  messages: thread.messages.map((m) =>
                    m.id === assistantId
                      ? {
                          ...m,
                          content: result.text,
                          status: 'complete',
                          source: result.source,
                          fallbackUsed: result.fallbackUsed,
                          fallbackReason: result.fallbackReason,
                          actionCard: result.actionCard,
                          settingWidgets: result.settingWidgets,
                          toolActions: result.toolActions?.length ? result.toolActions : undefined,
                        }
                      : m
                  ),
                }
          )
        );
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('[GuardianChat] AI turn failed:', err);
        const friendly = formatFriendlyAIError(err);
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
                          content: friendly.content,
                          status: 'complete',
                          error: true,
                          errorCode: friendly.errorCode,
                          onDeviceStatus: friendly.onDeviceStatus,
                        }
                      : m
                  ),
                }
          )
        );
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (activeGenerationRef.current?.messageId === assistantId) {
          activeGenerationRef.current = null;
        }
        setIsGenerating(false);
      }
    },
    [buildToolEnv, settings?.aiCloudModel, settings?.aiInferenceMode]
  );

  const sendMessage = useCallback(
    (rawText: string, attachment?: ContextAttachment) => {
      const content = rawText.trim();
      if (!content || isGenerating || !activeThread) return;

      const userMessage: ChatMessage = {
        id: createChatId(),
        role: 'user',
        content,
        timestamp: Date.now(),
        status: 'complete',
        contextAttachment: attachment,
      };

      const targetId = activeThread.id;
      const shouldUpdateTitle = activeThread.messages.length === 0;
      const messagesBeforeTurn = activeThread.messages;

      const nextSnapshot = threadsRef.current.map((thread) =>
        thread.id === targetId
          ? {
              ...thread,
              title: shouldUpdateTitle ? deriveThreadTitle(content) : thread.title,
              updatedAt: Date.now(),
              messages: [...thread.messages, userMessage],
            }
          : thread
      );

      void streamAssistantReply(
        targetId,
        messagesBeforeTurn,
        activeThread.rollingSummary,
        content,
        activeThread.mode,
        activeThread.pendingAppeal,
        attachment,
        nextSnapshot,
        activeThread.rollingSummaryCursorId,
        activeThread.pinnedGoal
      );
    },
    [activeThread, isGenerating, streamAssistantReply]
  );

  const createNewThread = useCallback(() => {
    stopGenerating();
    if (activeThread?.pendingAppeal || pendingAppeal) {
      clearGlobalPendingAppeal();
    }
    const existingEmpty = threads.find((t) => t.messages.length === 0 && !t.pendingAppeal);
    if (existingEmpty) {
      setActiveThreadId(existingEmpty.id);
      return;
    }

    const nextThread: ChatThread = {
      ...createDefaultStarterThread(),
      mode: activeThread?.mode ?? 'balanced',
    };
    setThreads((prev) => [nextThread, ...prev]);
    setActiveThreadId(nextThread.id);
  }, [activeThread?.mode, activeThread?.pendingAppeal, clearGlobalPendingAppeal, pendingAppeal, stopGenerating, threads]);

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
      const deletedThread = threadsRef.current.find((t) => t.id === threadId);
      if (deletedThread?.pendingAppeal) {
        clearGlobalPendingAppeal();
      }
      setThreads((prev) => {
        const remaining = prev.filter((t) => t.id !== threadId);
        if (remaining.length === 0) {
          const replacement = createDefaultStarterThread();
          setActiveThreadId(replacement.id);
          return [replacement];
        }
        if (activeThreadId === threadId) {
          setActiveThreadId(remaining[0].id);
        }
        return remaining;
      });
    },
    [activeThread?.id, activeThreadId, clearGlobalPendingAppeal, stopGenerating]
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
    async (messageId: string, status: ActionCardStatus) => {
      if (!activeThread) return;
      const targetMsg = activeThread.messages.find((m) => m.id === messageId);
      const card = targetMsg?.actionCard;
      if (!card) return;

      if (status === 'applied' && card.pendingTool) {
        if (IS_EXTENSION) {
          const res = await sendRuntimeMessageSafe<{
            ok?: boolean;
            summary?: string;
            error?: string;
            followUpMessage?: ChatMessage;
          }>({
            type: 'GUARDIAN_CHAT_CONFIRM_ACTION',
            payload: {
              threadId: activeThread.id,
              messageId,
              mode: activeThread.mode,
              pendingAppeal: activeThread.pendingAppeal,
              pendingTool: card.pendingTool,
            },
          });
          if (res) {
            skipNextAutoPersistRef.current = true;
            const followUpMsg: ChatMessage = res.followUpMessage || {
              id: createChatId(),
              role: 'assistant',
              content: res.ok
                ? `Confirmed — ${res.summary}.`
                : res.error || 'Could not apply that change.',
              timestamp: Date.now(),
              status: 'complete',
              error: !res.ok,
            };
            setThreads((prev) =>
              prev.map((thread) => {
                if (thread.id !== activeThread.id) return thread;
                const hasFollowUp = thread.messages.some((m) => m.id === followUpMsg.id);
                return {
                  ...thread,
                  updatedAt: Date.now(),
                  messages: [
                    ...thread.messages.map((m) =>
                      m.id === messageId && m.actionCard
                        ? {
                            ...m,
                            actionCard: {
                              ...m.actionCard,
                              status: res.ok ? ('applied' as const) : ('failed' as const),
                              errorMessage: res.ok
                                ? undefined
                                : res.error || 'Could not apply that change.',
                            },
                          }
                        : m
                    ),
                    ...(hasFollowUp ? [] : [followUpMsg]),
                  ],
                };
              })
            );
            return;
          }
        }

        const env = buildToolEnv(activeThread.mode, activeThread.pendingAppeal);
        const execResult = await guardianAIService.confirmPendingAction(card.pendingTool, env);

        const followUpMsg: ChatMessage = {
          id: createChatId(),
          role: 'assistant',
          content: execResult.ok
            ? `Confirmed — ${execResult.summary}.`
            : execResult.error || 'Could not apply that change.',
          timestamp: Date.now(),
          status: 'complete',
          error: !execResult.ok,
        };

        setThreads((prev) =>
          prev.map((thread) => {
            if (thread.id !== activeThread.id) return thread;
            return {
              ...thread,
              updatedAt: Date.now(),
              messages: [
                ...thread.messages.map((m) =>
                  m.id === messageId && m.actionCard
                    ? {
                        ...m,
                        actionCard: {
                          ...m.actionCard,
                          status: execResult.ok ? ('applied' as const) : ('failed' as const),
                          errorMessage: execResult.ok
                            ? undefined
                            : execResult.error || 'Could not apply that change.',
                        },
                      }
                    : m
                ),
                followUpMsg,
              ],
            };
          })
        );
        return;
      }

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
    [activeThread, buildToolEnv]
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
    const messagesBeforeUser = messages.slice(0, actualUserIndex);
    const trimmedMessages = messages.slice(0, actualUserIndex + 1);

    const nextSnapshot = threadsRef.current.map((thread) =>
      thread.id === activeThread.id
        ? { ...thread, messages: trimmedMessages, updatedAt: Date.now() }
        : thread
    );

    void streamAssistantReply(
      activeThread.id,
      messagesBeforeUser,
      activeThread.rollingSummary,
      lastUserMsg.content,
      activeThread.mode,
      activeThread.pendingAppeal,
      lastUserMsg.contextAttachment,
      nextSnapshot,
      activeThread.rollingSummaryCursorId,
      activeThread.pinnedGoal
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

      const messagesBeforeEdit = activeThread.messages.slice(0, idx);
      const truncated = [...messagesBeforeEdit, updatedUserMsg];

      const nextSnapshot = threadsRef.current.map((thread) =>
        thread.id === activeThread.id
          ? {
              ...thread,
              title: idx === 0 ? deriveThreadTitle(cleaned) : thread.title,
              messages: truncated,
              updatedAt: Date.now(),
            }
          : thread
      );

      void streamAssistantReply(
        activeThread.id,
        messagesBeforeEdit,
        activeThread.rollingSummary,
        cleaned,
        activeThread.mode,
        activeThread.pendingAppeal,
        original.contextAttachment,
        nextSnapshot,
        activeThread.rollingSummaryCursorId,
        activeThread.pinnedGoal
      );
    },
    [activeThread, isGenerating, streamAssistantReply]
  );

  const liveSessionInfo = useMemo(() => {
    const now = Date.now();
    const isBreak = Boolean(
      (guardianSession?.breakUntil && guardianSession.breakUntil > now) ||
        (focusSession?.isActive &&
          focusSession?.isBreak &&
          (!focusSession.endTime || focusSession.endTime > now))
    );
    if (isBreak) return null;

    if (guardianSession?.isActive && guardianSession.endsAt > now) {
      return {
        isActive: true,
        goal: guardianSession.goal,
        endsAt: guardianSession.endsAt,
        strictMode: Boolean(guardianSession.strictMode ?? settings?.strictMode),
      };
    }

    if (
      focusSession?.isActive &&
      !focusSession?.isBreak &&
      (!focusSession.endTime || focusSession.endTime > now)
    ) {
      const endsAt =
        focusSession.endTime || now + Math.max(0, focusSession.remainingTime || 0) * 1000;
      return {
        isActive: true,
        goal: (focusSession.task || '').trim() || 'Deep Work Focus',
        endsAt,
        strictMode: Boolean(focusSession.strictMode ?? settings?.strictMode),
      };
    }

    return null;
  }, [focusSession, guardianSession, settings?.strictMode]);

  const extendActiveSession = useCallback(async (minutes: number = 10) => {
    if (IS_EXTENSION) {
      const res = await sendRuntimeMessageSafe<{ session?: GuardianGoalSession }>({
        type: 'EXTEND_GUARDIAN_SESSION',
        minutes,
      });
      if (res?.session) {
        setGuardianSession(res.session);
      }
    } else {
      const addMs = minutes * 60_000;
      setGuardianSession((prev) =>
        prev
          ? {
              ...prev,
              endsAt: Math.max(Date.now(), prev.endsAt) + addMs,
              durationMinutes: prev.durationMinutes + minutes,
            }
          : null
      );
    }
  }, []);

  const updateActiveGoal = useCallback(
    async (newGoal: string) => {
      const cleaned = newGoal.trim().slice(0, 200);
      if (!cleaned) return;
      if (IS_EXTENSION) {
        const res = await sendRuntimeMessageSafe<{ session?: GuardianGoalSession }>({
          type: 'UPDATE_GUARDIAN_GOAL',
          goal: cleaned,
        });
        if (res?.session) {
          setGuardianSession(res.session);
        }
      } else {
        setGuardianSession((prev) => (prev ? { ...prev, goal: cleaned } : null));
        setFocusSession?.((prev: FocusSession) => ({ ...prev, task: cleaned }));
      }
    },
    [setFocusSession]
  );

  const endActiveSession = useCallback(async () => {
    if (liveSessionInfo?.strictMode) {
      sendMessage('I need to end my focus session early.');
      return;
    }
    if (IS_EXTENSION) {
      await sendRuntimeMessageSafe({ type: 'END_GUARDIAN_SESSION' });
    }
    setGuardianSession((prev) =>
      prev ? { ...prev, isActive: false, breakUntil: null } : null
    );
    if (focusSession?.isActive) {
      await resetSession?.();
    }
  }, [focusSession?.isActive, liveSessionInfo?.strictMode, resetSession, sendMessage]);

  return {
    threads,
    activeThread,
    liveSessionInfo,
    isGenerating,
    sendMessage,
    stopGenerating,
    createNewThread,
    selectThread,
    deleteThread,
    setMode,
    setPinnedGoal,
    extendActiveSession,
    updateActiveGoal,
    endActiveSession,
    updateActionCardStatus,
    setMessageFeedback,
    regenerateLastReply,
    editAndResendMessage,
  };
}
