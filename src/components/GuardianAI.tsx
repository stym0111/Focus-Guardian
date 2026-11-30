import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ShieldCheck,
  Sparkles,
  Send,
  Lock,
  Coffee,
  Trash2,
  X,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Cloud,
  StopCircle,
} from 'lucide-react';
import { useAppContext } from '../contexts/AppContext';
import { IS_EXTENSION, STORAGE_KEYS } from '../constants';
import { cn } from '../lib/utils';
import {
  GuardianAppealContext,
  GuardianChatMessage,
  GuardianGoalSession,
} from '../types';
import {
  checkOnDeviceAvailability,
  streamSupremeCourtChat,
  type OnDeviceStatus,
} from '../ai/hybridClient';
import type { GuardianToolContext } from '../ai/tools';

const PRESET_MINUTES = [25, 45, 60] as const;

const LOCAL_KEYS = {
  SESSION: 'fg_guardian_session',
  APPEAL: 'fg_guardian_appeal',
  CHAT: 'fg_guardian_chat',
};

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const GuardianAI: React.FC = () => {
  const {
    sites = [],
    focusHistory = [],
    settings,
    updateSettings,
    setFocusSession,
  } = useAppContext() as any;

  // Session, appeal & chat state
  const [guardianSession, setGuardianSession] = useState<GuardianGoalSession | null>(() =>
    IS_EXTENSION ? null : readLocalJson<GuardianGoalSession | null>(LOCAL_KEYS.SESSION, null)
  );
  const [pendingAppeal, setPendingAppeal] = useState<GuardianAppealContext | null>(() =>
    IS_EXTENSION ? null : readLocalJson<GuardianAppealContext | null>(LOCAL_KEYS.APPEAL, null)
  );
  const [messages, setMessages] = useState<GuardianChatMessage[]>(() =>
    IS_EXTENSION ? [] : readLocalJson<GuardianChatMessage[]>(LOCAL_KEYS.CHAT, [])
  );

  // Goal commitment form state
  const [goalDraft, setGoalDraft] = useState('');
  const [selectedMinutes, setSelectedMinutes] = useState<number>(45);
  const [isCustomDuration, setIsCustomDuration] = useState(false);
  const [customMinutes, setCustomMinutes] = useState('30');
  const [strictDraft, setStrictDraft] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Chat composer & streaming state
  const [chatInput, setChatInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [onDeviceStatus, setOnDeviceStatus] = useState<OnDeviceStatus>('unavailable');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const handledAppealTimestampRef = useRef<number | null>(null);

  // Live 1s ticker for session & break countdowns
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Probe local Gemini Nano readiness once on mount
  useEffect(() => {
    let mounted = true;
    checkOnDeviceAvailability().then((status) => {
      if (mounted) setOnDeviceStatus(status);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Sync with chrome.storage.local in Extension mode
  useEffect(() => {
    if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.storage?.local) return;

    const loadFromStorage = () => {
      chrome.storage.local.get(
        [
          STORAGE_KEYS.GUARDIAN_SESSION,
          STORAGE_KEYS.GUARDIAN_PENDING_APPEAL,
          STORAGE_KEYS.GUARDIAN_CHAT_HISTORY,
        ],
        (res) => {
          setGuardianSession((res[STORAGE_KEYS.GUARDIAN_SESSION] as GuardianGoalSession) || null);
          setPendingAppeal(
            (res[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL] as GuardianAppealContext) || null
          );
          if (Array.isArray(res[STORAGE_KEYS.GUARDIAN_CHAT_HISTORY])) {
            setMessages(res[STORAGE_KEYS.GUARDIAN_CHAT_HISTORY] as GuardianChatMessage[]);
          }
        }
      );
    };

    loadFromStorage();

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') return;
      if (changes[STORAGE_KEYS.GUARDIAN_SESSION]) {
        setGuardianSession(
          (changes[STORAGE_KEYS.GUARDIAN_SESSION].newValue as GuardianGoalSession) || null
        );
      }
      if (changes[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]) {
        setPendingAppeal(
          (changes[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL].newValue as GuardianAppealContext) || null
        );
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => chrome.storage.onChanged.removeListener(handleStorageChange);
  }, []);

  // Persist chat history
  const persistMessages = useCallback((next: GuardianChatMessage[]) => {
    const trimmed = next.slice(-40);
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ [STORAGE_KEYS.GUARDIAN_CHAT_HISTORY]: trimmed });
    } else {
      writeLocalJson(LOCAL_KEYS.CHAT, trimmed);
    }
  }, []);

  // Auto-prompt user when a fresh pendingAppeal arrives (especially verdict 2 autoTriggered or Appeal click)
  useEffect(() => {
    if (!pendingAppeal) return;
    if (handledAppealTimestampRef.current === pendingAppeal.requestedAt) return;
    handledAppealTimestampRef.current = pendingAppeal.requestedAt;

    const openerText = pendingAppeal.autoTriggered
      ? `I paused **${pendingAppeal.domain}**${pendingAppeal.title ? ` (“${pendingAppeal.title.slice(0, 70)}”)` : ''} because I wasn't sure if it supports your goal. Briefly tell me why you need this page.`
      : `You appealed the block on **${pendingAppeal.domain}**${pendingAppeal.title ? ` (“${pendingAppeal.title.slice(0, 70)}”)` : ''}. Explain why it helps your current goal or if you need temporary access.`;

    setMessages((prev) => {
      // Avoid duplicating if the last message already mentions this exact domain recently
      const last = prev[prev.length - 1];
      if (
        last &&
        last.role === 'assistant' &&
        Date.now() - last.timestamp < 5000 &&
        last.text.includes(pendingAppeal.domain)
      ) {
        return prev;
      }
      const next: GuardianChatMessage[] = [
        ...prev,
        {
          id: `appeal-${pendingAppeal.requestedAt}`,
          role: 'assistant',
          text: openerText,
          timestamp: Date.now(),
        },
      ];
      persistMessages(next);
      return next;
    });

    setTimeout(() => chatInputRef.current?.focus(), 120);
  }, [pendingAppeal, persistMessages]);

  // Auto-scroll chat to bottom
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isStreaming]);

  const dismissPendingAppeal = useCallback(() => {
    setPendingAppeal(null);
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.remove(STORAGE_KEYS.GUARDIAN_PENDING_APPEAL);
    } else {
      writeLocalJson(LOCAL_KEYS.APPEAL, null);
    }
  }, []);

  // --- Session & Override Actions (wired to background in Extension, local state in Preview) ---

  const handleStartSession = useCallback(
    async (goal: string, durationMinutes: number, strictMode: boolean) => {
      const cleanGoal = goal.trim();
      if (!cleanGoal) return;
      const mins = Math.max(1, Math.min(240, Math.round(durationMinutes)));

      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        await new Promise<void>((resolve) => {
          chrome.runtime.sendMessage(
            {
              type: 'START_GUARDIAN_SESSION',
              goal: cleanGoal,
              durationMinutes: mins,
              strictMode,
            },
            (res) => {
              if (res?.session) {
                setGuardianSession(res.session);
              }
              resolve();
            }
          );
        });
      } else {
        const now = Date.now();
        const session: GuardianGoalSession = {
          id: `gs-${now}`,
          goal: cleanGoal,
          startedAt: now,
          endsAt: now + mins * 60_000,
          durationMinutes: mins,
          strictMode,
          isActive: true,
        };
        setGuardianSession(session);
        writeLocalJson(LOCAL_KEYS.SESSION, session);
        if (typeof setFocusSession === 'function') {
          setFocusSession({
            isActive: true,
            duration: mins * 60,
            remainingTime: mins * 60,
            mode: 'Pomodoro',
            isPaused: false,
            startTime: now,
            lastTickTime: now,
          });
        }
      }
    },
    [setFocusSession]
  );

  const handleEndSession = useCallback(async () => {
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      await new Promise<void>((resolve) => {
        chrome.runtime.sendMessage({ type: 'END_GUARDIAN_SESSION' }, () => {
          setGuardianSession(null);
          resolve();
        });
      });
    } else {
      setGuardianSession(null);
      writeLocalJson(LOCAL_KEYS.SESSION, null);
      if (typeof setFocusSession === 'function') {
        setFocusSession((prev: any) => ({ ...prev, isActive: false, isPaused: false }));
      }
    }
    dismissPendingAppeal();
  }, [dismissPendingAppeal, setFocusSession]);

  const handleGrantBreak = useCallback(async (minutes: number, reason: string) => {
    const mins = Math.max(1, Math.min(45, Math.round(minutes)));
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      await new Promise<void>((resolve) => {
        chrome.runtime.sendMessage(
          { type: 'GRANT_GUARDIAN_BREAK', minutes: mins, reason },
          (res) => {
            if (res?.session) {
              setGuardianSession(res.session);
            }
            resolve();
          }
        );
      });
    } else {
      setGuardianSession((prev) => {
        if (!prev) return prev;
        const updated: GuardianGoalSession = { ...prev, breakUntil: Date.now() + mins * 60_000 };
        writeLocalJson(LOCAL_KEYS.SESSION, updated);
        return updated;
      });
    }
    dismissPendingAppeal();
  }, [dismissPendingAppeal]);

  const handleOverrideSite = useCallback(
    async (
      domain: string,
      url: string | undefined,
      allow: boolean,
      durationMinutes?: number,
      reason?: string
    ) => {
      if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        await new Promise<void>((resolve) => {
          chrome.runtime.sendMessage(
            {
              type: 'GUARDIAN_OVERRIDE_VERDICT',
              domain,
              url: url || pendingAppeal?.url,
              allow,
              durationMinutes,
              reason,
            },
            () => resolve()
          );
        });
      }
      if (allow) {
        dismissPendingAppeal();
      }
    },
    [dismissPendingAppeal, pendingAppeal?.url]
  );

  // --- Send Message to Streaming Supreme Court AI ---

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || isStreaming) return;

      const userMsg: GuardianChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: trimmed,
        timestamp: Date.now(),
      };
      const assistantId = `a-${Date.now() + 1}`;
      const placeholderAssistant: GuardianChatMessage = {
        id: assistantId,
        role: 'assistant',
        text: '',
        timestamp: Date.now() + 1,
        isStreaming: true,
        toolActions: [],
      };

      const historySnapshot = messages
        .filter((m) => !m.isStreaming && m.text.trim().length > 0)
        .map((m) => ({ role: m.role, text: m.text }));

      setMessages((prev) => {
        const next = [...prev, userMsg, placeholderAssistant];
        return next;
      });
      setChatInput('');
      setIsStreaming(true);

      const toolContext: GuardianToolContext = {
        sites,
        focusHistory,
        settings,
        updateSettings,
        guardianSession,
        onStartGuardianSession: handleStartSession,
        onEndGuardianSession: handleEndSession,
        onGrantBreak: handleGrantBreak,
        onOverrideSite: handleOverrideSite,
      };

      const remainingMinutes =
        guardianSession && guardianSession.isActive
          ? Math.max(0, Math.ceil((guardianSession.endsAt - Date.now()) / 60_000))
          : 0;

      const breakRemainingMinutes =
        guardianSession?.breakUntil && guardianSession.breakUntil > Date.now()
          ? Math.ceil((guardianSession.breakUntil - Date.now()) / 60_000)
          : 0;

      try {
        const result = await streamSupremeCourtChat({
          history: historySnapshot,
          userMessage: trimmed,
          contextSnapshot: {
            goal: guardianSession?.isActive ? guardianSession.goal : undefined,
            remainingMinutes,
            strictMode: Boolean(guardianSession?.strictMode ?? settings?.strictMode),
            stayInControl: Boolean(settings?.stayInControl),
            pendingAppeal: pendingAppeal
              ? {
                  domain: pendingAppeal.domain,
                  url: pendingAppeal.url,
                  title: pendingAppeal.title,
                  verdict: pendingAppeal.verdict,
                  requestedAt: pendingAppeal.requestedAt,
                  autoTriggered: pendingAppeal.autoTriggered,
                }
              : undefined,
          },
          toolContext,
          inferenceMode: settings?.aiInferenceMode || 'prefer_on_device',
          cloudModel: settings?.aiCloudModel || 'gemini-2.5-flash-lite',
          onTextUpdate: (visibleText) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, text: visibleText } : m))
            );
          },
          onToolAction: (actionSummary) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolActions: [...(m.toolActions || []), actionSummary] }
                  : m
              )
            );
          },
        });

        setMessages((prev) => {
          const finalMessages = prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  text: result.text,
                  isStreaming: false,
                  source: result.source,
                  toolActions: result.toolActions,
                }
              : m
          );
          persistMessages(finalMessages);
          return finalMessages;
        });
      } catch (err: any) {
        console.error('[GuardianAI] Chat error:', err);
        const rawErr = String(err?.message || '');
        const friendlyErr = rawErr.includes('API') || rawErr.includes('firebase') || rawErr.includes('403')
          ? 'Guardian AI could not reach Firebase AI Logic right now. Ensure Gemini Developer API is enabled in your Firebase Console or switch inference preference in Settings.'
          : 'Guardian AI ran into a temporary issue processing that request. Please try again.';

        setMessages((prev) => {
          const finalMessages = prev.map((m) =>
            m.id === assistantId
              ? { ...m, text: friendlyErr, isStreaming: false }
              : m
          );
          persistMessages(finalMessages);
          return finalMessages;
        });
      } finally {
        setIsStreaming(false);
      }
    },
    [
      isStreaming,
      messages,
      sites,
      focusHistory,
      settings,
      updateSettings,
      guardianSession,
      pendingAppeal,
      handleStartSession,
      handleEndSession,
      handleGrantBreak,
      handleOverrideSite,
      persistMessages,
    ]
  );

  const handleSubmitGoalForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = goalDraft.trim();
    if (!trimmed) {
      setFormError('Describe the single task you are focusing on.');
      return;
    }
    const mins = isCustomDuration ? parseInt(customMinutes, 10) : selectedMinutes;
    if (!Number.isFinite(mins) || mins < 1 || mins > 240) {
      setFormError('Enter a duration between 1 and 240 minutes.');
      return;
    }
    setFormError(null);
    await handleStartSession(trimmed, mins, strictDraft);
    setGoalDraft('');
  };

  const handleEndSessionClick = () => {
    if (guardianSession?.strictMode) {
      sendMessage('I need to end my focus session early. Can you review my request?');
      return;
    }
    handleEndSession();
  };

  const handleClearChat = () => {
    if (isStreaming) return;
    setMessages([]);
    persistMessages([]);
  };

  const isActive = Boolean(guardianSession?.isActive && guardianSession.endsAt > nowMs);
  const isOnBreak = Boolean(guardianSession?.breakUntil && guardianSession.breakUntil > nowMs);
  const remainingMs = isActive && guardianSession ? Math.max(0, guardianSession.endsAt - nowMs) : 0;
  const breakRemainingMs =
    isOnBreak && guardianSession?.breakUntil
      ? Math.max(0, guardianSession.breakUntil - nowMs)
      : 0;

  const inferencePref = settings?.aiInferenceMode || 'prefer_on_device';
  const engineLabel =
    inferencePref === 'only_in_cloud'
      ? 'Cloud Gemini'
      : inferencePref === 'only_on_device'
      ? onDeviceStatus === 'available'
        ? 'Gemini Nano (On-device)'
        : 'On-device only'
      : onDeviceStatus === 'available'
      ? 'Hybrid · Nano Ready'
      : 'Hybrid · Cloud Active';

  const quickPrompts = pendingAppeal
    ? [
        `I need ${pendingAppeal.domain} for research on my goal`,
        `Allow ${pendingAppeal.domain} for 10 minutes`,
      ]
    : [
        'Can I take a 10 min break?',
        'How is my focus today?',
        settings?.stayInControl ? 'Turn off Stay in Control' : 'Turn on Stay in Control',
      ];

  return (
    <div className="flex flex-col gap-3.5 pb-4">
      {/* Compact Header Strip */}
      <div className="flex items-center justify-between px-0.5">
        <div className="flex items-center gap-2">
          <Sparkles size={15} className="text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-bold tracking-tight text-slate-900 dark:text-zinc-100">
            Guardian AI
          </h2>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
          {onDeviceStatus === 'available' && inferencePref !== 'only_in_cloud' ? (
            <Cpu size={12} className="text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Cloud size={12} className="text-slate-400 dark:text-zinc-500" />
          )}
          <span>{engineLabel}</span>
        </div>
      </div>

      {/* Active Goal Session OR Commitment Card */}
      {isActive && guardianSession ? (
        <section className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-xs space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                <ShieldCheck size={13} />
                <span>Active Focus Goal</span>
                {guardianSession.strictMode && (
                  <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 ml-1">
                    <Lock size={11} />
                    Strict
                  </span>
                )}
              </div>
              <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100 leading-snug break-words">
                {guardianSession.goal}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="text-lg font-extrabold font-mono tabular-nums text-slate-900 dark:text-zinc-50 leading-none">
                {formatCountdown(remainingMs)}
              </div>
              <div className="text-[10px] font-medium text-slate-400 dark:text-zinc-500 mt-1">
                remaining
              </div>
            </div>
          </div>

          {isOnBreak && (
            <div className="flex items-center justify-between rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              <div className="flex items-center gap-2 font-medium">
                <Coffee size={14} />
                <span>Controlled break active</span>
              </div>
              <span className="font-mono font-bold tabular-nums">
                {formatCountdown(breakRemainingMs)}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-zinc-800">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">
              {settings?.stayInControl
                ? 'Stay in Control ON · Auto-chaining sessions'
                : 'AI checks tabs automatically against your goal'}
            </span>
            <button
              type="button"
              onClick={handleEndSessionClick}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 transition-colors cursor-pointer shrink-0 ml-2"
            >
              <StopCircle size={13} />
              <span>{guardianSession.strictMode ? 'Request End' : 'End'}</span>
            </button>
          </div>
        </section>
      ) : (
        <form
          onSubmit={handleSubmitGoalForm}
          className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-xs space-y-3"
        >
          <div className="space-y-1">
            <label
              htmlFor="guardian-goal-input"
              className="block text-sm font-bold text-slate-900 dark:text-zinc-100"
            >
              What are you focusing on?
            </label>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Define one clear task. Guardian AI evaluates each tab against this goal.
            </p>
          </div>

          <textarea
            id="guardian-goal-input"
            rows={2}
            value={goalDraft}
            onChange={(e) => {
              setGoalDraft(e.target.value);
              if (formError) setFormError(null);
            }}
            placeholder="e.g. Complete 3 pages of my research paper"
            className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-3 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none resize-none"
          />

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              How long will you focus?
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {PRESET_MINUTES.map((mins) => {
                const active = !isCustomDuration && selectedMinutes === mins;
                return (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => {
                      setIsCustomDuration(false);
                      setSelectedMinutes(mins);
                    }}
                    className={cn(
                      'rounded-lg py-1.5 text-xs font-semibold tabular-nums border transition-colors cursor-pointer',
                      active
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-slate-50 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-700'
                    )}
                  >
                    {mins}m
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setIsCustomDuration(true)}
                className={cn(
                  'rounded-lg py-1.5 text-xs font-semibold border transition-colors cursor-pointer',
                  isCustomDuration
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-700'
                )}
              >
                Custom
              </button>
            </div>

            {isCustomDuration && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={240}
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(e.target.value)}
                  className="w-24 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-semibold tabular-nums text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
                <span className="text-xs text-slate-500 dark:text-zinc-400">minutes</span>
              </div>
            )}
          </div>

          <label className="flex items-start gap-2.5 rounded-xl bg-slate-50 dark:bg-zinc-950/70 border border-slate-200/70 dark:border-zinc-800 p-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={strictDraft}
              onChange={(e) => setStrictDraft(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-emerald-600 cursor-pointer"
            />
            <span className="text-xs leading-snug text-slate-600 dark:text-zinc-300">
              <strong className="font-semibold text-slate-800 dark:text-zinc-100 block">
                Strict Mode
              </strong>
              Stay focused until the timer ends. Leaving early requires explaining why.
            </span>
          </label>

          {formError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{formError}</p>
          )}

          <button
            type="submit"
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-all cursor-pointer"
          >
            Start Session
          </button>
        </form>
      )}

      {/* Pending Appeal Context Card */}
      {pendingAppeal && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/90 dark:bg-amber-950/30 p-3 flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle
              size={15}
              className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-amber-900 dark:text-amber-200 truncate">
                {pendingAppeal.autoTriggered ? 'Justification Requested' : 'Site Appeal'}:{' '}
                {pendingAppeal.domain}
              </div>
              {pendingAppeal.title && (
                <div className="text-[11px] text-amber-800/80 dark:text-amber-300/80 truncate">
                  {pendingAppeal.title}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={dismissPendingAppeal}
            aria-label="Dismiss appeal context"
            className="text-amber-700/70 hover:text-amber-900 dark:text-amber-400/70 dark:hover:text-amber-200 p-0.5 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Supreme Court Streaming Chat Panel */}
      <section className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-100 dark:border-zinc-800">
          <div className="text-xs font-bold text-slate-800 dark:text-zinc-100">
            Appeal &amp; Focus Coach
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClearChat}
              disabled={isStreaming}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors cursor-pointer disabled:opacity-40"
              title="Clear conversation"
            >
              <Trash2 size={12} />
              <span>Clear</span>
            </button>
          )}
        </div>

        {/* Message List */}
        <div className="p-3.5 space-y-3 min-h-[200px] max-h-[340px] overflow-y-auto custom-scrollbar">
          {messages.length === 0 ? (
            <div className="py-4 text-center space-y-3">
              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed max-w-[260px] mx-auto">
                Appeal a blocked site, request a controlled break, review your usage stats, or
                adjust Focus Guardian settings.
              </p>
              <div className="flex flex-wrap justify-center gap-1.5">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => sendMessage(prompt)}
                    className="rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800/80 hover:bg-slate-100 dark:hover:bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-zinc-300 transition-colors cursor-pointer text-left"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'flex flex-col gap-1',
                  msg.role === 'user' ? 'items-end' : 'items-start'
                )}
              >
                {msg.role === 'assistant' && msg.toolActions && msg.toolActions.length > 0 && (
                  <div className="flex flex-col gap-1 max-w-[92%]">
                    {msg.toolActions.map((action, idx) => (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/60 dark:border-emerald-800/40 rounded-lg px-2 py-1"
                      >
                        <CheckCircle2 size={12} className="shrink-0" />
                        <span>{action}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div
                  className={cn(
                    'rounded-2xl px-3 py-2 text-xs leading-relaxed max-w-[90%] whitespace-pre-wrap break-words',
                    msg.role === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-sm'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-100 rounded-bl-sm'
                  )}
                >
                  {msg.text ? (
                    msg.text
                  ) : msg.isStreaming ? (
                    <span className="text-slate-400 dark:text-zinc-400">Thinking…</span>
                  ) : null}
                </div>

                {msg.role === 'assistant' && !msg.isStreaming && msg.source && (
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500 px-1">
                    {msg.source === 'on_device' ? 'Gemini Nano (on-device)' : 'Gemini (cloud)'}
                  </span>
                )}
              </div>
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Quick prompts row if appeal is active even with existing messages */}
        {pendingAppeal && messages.length > 0 && !isStreaming && (
          <div className="px-3 pb-2 flex flex-wrap gap-1.5">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => sendMessage(prompt)}
                className="rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800/80 hover:bg-slate-100 dark:hover:bg-zinc-800 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-zinc-300 transition-colors cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {/* Chat Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(chatInput);
          }}
          className="p-2.5 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/60 flex items-end gap-2"
        >
          <textarea
            ref={chatInputRef}
            rows={1}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage(chatInput);
              }
            }}
            placeholder={
              pendingAppeal
                ? `Explain why you need ${pendingAppeal.domain}...`
                : 'Ask Guardian AI for a break, appeal, or stats...'
            }
            disabled={isStreaming}
            className="flex-1 max-h-24 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none resize-none"
          />
          <button
            type="submit"
            disabled={isStreaming || !chatInput.trim()}
            aria-label="Send message"
            className="h-8 w-8 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-zinc-700 text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Send size={14} />
          </button>
        </form>
      </section>
    </div>
  );
};
