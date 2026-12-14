import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { ArrowDown, AlertTriangle, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useAppContext } from '../../contexts/AppContext';
import { IS_EXTENSION, SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../../constants';
import { signIn, FIREBASE_ENABLED } from '../../firebase';
import { aiService } from '../../ai';
import { useGuardianChat } from './useGuardianChat';
import { ChatHeader } from './ChatHeader';
import { ThreadDrawer } from './ThreadDrawer';
import { EmptyState } from './EmptyState';
import { MessageBubble } from './MessageBubble';
import { ChatComposer } from './ChatComposer';
import { ContextAttachment, StarterPrompt } from './types';

export const GuardianAI: React.FC = () => {
  const { topSites, user, isAuthReady, isAuthLoading, setIsAuthLoading } = useAppContext();
  const {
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
  } = useGuardianChat();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [aiHealthNotice, setAiHealthNotice] = useState<{
    status: 'ok' | 'fail_open' | 'fallback';
    source?: 'on_device' | 'in_cloud';
    reason?: string;
    errorCode?: string;
    updatedAt: number;
  } | null>(null);
  const [dismissedHealthTs, setDismissedHealthTs] = useState<number>(0);
  const [isEnablingLocalAi, setIsEnablingLocalAi] = useState(false);
  const [localAiProgress, setLocalAiProgress] = useState<number | null>(null);

  useEffect(() => {
    if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.storage?.session) return;
    let mounted = true;
    chrome.storage.session
      .get([SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH])
      .then((res) => {
        if (!mounted) return;
        const val = res?.[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH];
        if (val && typeof val === 'object') setAiHealthNotice(val as any);
      })
      .catch(() => {});

    const onChanged = (changes: Record<string, any>, areaName?: string) => {
      if (areaName !== 'session') return;
      if (Object.prototype.hasOwnProperty.call(changes, SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH)) {
        setAiHealthNotice(changes[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]?.newValue || null);
      }
    };
    chrome.storage.onChanged?.addListener(onChanged);
    return () => {
      mounted = false;
      chrome.storage.onChanged?.removeListener(onChanged);
    };
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const topSiteSummary = useMemo(() => {
    const valid = (topSites || [])
      .filter((s: any) => s?.domain && s.domain !== '__short-videos__')
      .slice(0, 2)
      .map((s: any) => s.domain);
    return valid.length > 0 ? valid.join(', ') : 'Active session tabs';
  }, [topSites]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    bottomAnchorRef.current?.scrollIntoView({ behavior, block: 'end' });
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distanceFromBottom < 64;
    stickToBottomRef.current = isNearBottom;
    setShowScrollBottom(!isNearBottom && (activeThread?.messages.length ?? 0) > 0);
  }, [activeThread?.messages.length]);

  // Keep feed pinned to bottom while streaming or adding new messages
  const messageCount = activeThread?.messages.length ?? 0;
  const lastMessageContent = activeThread?.messages[messageCount - 1]?.content ?? '';

  useEffect(() => {
    if (stickToBottomRef.current) {
      bottomAnchorRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    }
  }, [messageCount, lastMessageContent, activeThread?.id]);

  // Reset scroll button on thread switch
  useEffect(() => {
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }, [activeThread?.id]);

  const handleCopyMessage = useCallback((content: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(content).catch(() => {});
    }
  }, []);

  const handleSignIn = useCallback(async () => {
    if (!FIREBASE_ENABLED || isAuthLoading) return;
    setIsAuthLoading?.(true);
    try {
      await signIn();
    } catch (err) {
      console.error('[GuardianAI] Google sign-in failed:', err);
    } finally {
      setIsAuthLoading?.(false);
    }
  }, [isAuthLoading, setIsAuthLoading]);

  const handleEnableLocalAi = useCallback(() => {
    if (isEnablingLocalAi) return;
    setIsEnablingLocalAi(true);
    setLocalAiProgress(0);
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local
        .set({ [STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE]: { startedAt: Date.now() } })
        .catch(() => {});
    }

    // Call synchronously inside click handler to preserve Chrome's transient user activation
    void aiService
      .warmUpLocalModel({
        skipAvailabilityCheck: true,
        onProgress: (p) => {
          setLocalAiProgress(Math.max(0, Math.min(100, Math.round(p * 100))));
        },
      })
      .then((status) => {
        if (status === 'available') {
          setLocalAiProgress(100);
          if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({ type: 'PREWARM_GUARDIAN_AI' }, () => {
              void chrome.runtime?.lastError;
            });
          }
          regenerateLastReply();
        }
      })
      .catch(() => {})
      .finally(() => {
        setIsEnablingLocalAi(false);
      });
  }, [isEnablingLocalAi, regenerateLastReply]);

  const handleSelectStarter = useCallback(
    (starter: StarterPrompt) => {
      const attachment: ContextAttachment | undefined = starter.intent
        ? {
            id: `starter_${starter.id}`,
            intent: starter.intent,
            label:
              starter.intent === 'goal'
                ? 'Focus goal'
                : starter.intent === 'urgent'
                ? 'Urgent request'
                : 'Browsing context',
            detail:
              starter.intent === 'site-context'
                ? topSiteSummary
                : starter.title,
          }
        : undefined;
      sendMessage(starter.prompt, attachment);
    },
    [sendMessage, topSiteSummary]
  );

  if (!activeThread) return null;

  const lastAssistantId = [...activeThread.messages]
    .reverse()
    .find((m) => m.role === 'assistant')?.id;

  return (
    <div className="relative flex-1 min-h-0 h-full flex flex-col bg-slate-50/60 dark:bg-zinc-950 overflow-hidden">
      {/* Sub-header */}
      <ChatHeader
        mode={activeThread.mode}
        pinnedGoal={activeThread.pinnedGoal}
        liveSessionInfo={liveSessionInfo}
        threadCount={threads.length}
        onOpenDrawer={() => setDrawerOpen(true)}
        onNewChat={createNewThread}
        onChangeMode={setMode}
        onClearGoal={() => setPinnedGoal(undefined)}
        onExtendSession={() => void extendActiveSession(10)}
        onUpdateGoal={(goal) => void updateActiveGoal(goal)}
        onEndSession={() => void endActiveSession()}
      />

      {/* Slide-over History Drawer */}
      <ThreadDrawer
        isOpen={drawerOpen}
        threads={threads}
        activeThreadId={activeThread.id}
        onClose={() => setDrawerOpen(false)}
        onSelectThread={selectThread}
        onCreateThread={createNewThread}
        onDeleteThread={deleteThread}
      />

      {aiHealthNotice &&
        aiHealthNotice.status === 'fail_open' &&
        !(aiHealthNotice.errorCode === 'AUTH_REQUIRED' && (!isAuthReady || Boolean(user))) &&
        aiHealthNotice.updatedAt > dismissedHealthTs &&
        Date.now() - aiHealthNotice.updatedAt < 15 * 60_000 && (
          <div className="mx-3 mt-2 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/90 dark:bg-amber-950/35 px-3 py-2 flex items-start justify-between gap-2 text-[11.5px] text-amber-800 dark:text-amber-200 shrink-0">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0">
                <span>
                  {aiHealthNotice.errorCode === 'AUTH_REQUIRED'
                    ? 'AI1 tab screening needs Google sign-in. Your focus session continues normally.'
                    : 'AI1 tab screening is not working right now — your focus session continues normally.'}
                </span>
                {aiHealthNotice.errorCode === 'AUTH_REQUIRED' && !user && (
                  <button
                    type="button"
                    disabled={Boolean(isAuthLoading)}
                    onClick={() => void handleSignIn()}
                    className="ml-1.5 font-semibold underline hover:text-amber-950 dark:hover:text-amber-100 cursor-pointer disabled:opacity-50"
                  >
                    {isAuthLoading ? 'Signing in...' : 'Sign in'}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDismissedHealthTs(aiHealthNotice.updatedAt)}
              aria-label="Dismiss screening status notice"
              className="p-0.5 rounded text-amber-700/70 dark:text-amber-300/70 hover:text-amber-950 cursor-pointer shrink-0"
            >
              <X size={13} />
            </button>
          </div>
        )}

      {/* Scrollable Conversation Area */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 min-h-0 overflow-y-auto custom-thin-scrollbar flex flex-col"
        >
          {activeThread.messages.length === 0 ? (
            <EmptyState onSelectPrompt={handleSelectStarter} />
          ) : (
            <div className="px-4 py-4 space-y-5">
              {activeThread.messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  isLatestAssistant={message.id === lastAssistantId}
                  isGenerating={isGenerating}
                  onCopy={handleCopyMessage}
                  onRegenerate={regenerateLastReply}
                  onFeedback={setMessageFeedback}
                  onEditResend={editAndResendMessage}
                  onActionCardDecision={updateActionCardStatus}
                  isSignedIn={Boolean(user)}
                  isAuthLoading={Boolean(isAuthLoading)}
                  onSignIn={handleSignIn}
                  isEnablingLocalAi={isEnablingLocalAi}
                  localAiProgress={localAiProgress}
                  onEnableLocalAi={handleEnableLocalAi}
                />
              ))}
              <div ref={bottomAnchorRef} className="h-1" />
            </div>
          )}
        </div>

        {/* Floating Scroll-to-Latest Button */}
        <AnimatePresence>
          {showScrollBottom && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 8, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.92 }}
              transition={{ duration: 0.15 }}
              onClick={() => scrollToBottom('smooth')}
              aria-label="Scroll to latest message"
              className="absolute bottom-3 right-4 w-8 h-8 rounded-full bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 shadow-md flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer z-10"
            >
              <ArrowDown size={15} />
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Pinned Composer Dock */}
      <ChatComposer
        isGenerating={isGenerating}
        topSiteSummary={topSiteSummary}
        activeGoal={liveSessionInfo?.goal || activeThread.pinnedGoal}
        onSend={sendMessage}
        onStop={stopGenerating}
      />
    </div>
  );
};
