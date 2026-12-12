import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { ArrowDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useAppContext } from '../../contexts/AppContext';
import { signIn, FIREBASE_ENABLED } from '../../firebase';
import { useGuardianChat } from './useGuardianChat';
import { ChatHeader } from './ChatHeader';
import { ThreadDrawer } from './ThreadDrawer';
import { EmptyState } from './EmptyState';
import { MessageBubble } from './MessageBubble';
import { ChatComposer } from './ChatComposer';
import { ContextAttachment, StarterPrompt } from './types';

export const GuardianAI: React.FC = () => {
  const { topSites, user, isAuthLoading, setIsAuthLoading } = useAppContext();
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
