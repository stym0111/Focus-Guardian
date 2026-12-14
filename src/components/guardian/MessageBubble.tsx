import React, { useState } from 'react';
import {
  Shield,
  Copy,
  Check,
  RotateCcw,
  ThumbsUp,
  ThumbsDown,
  Pencil,
  Target,
  Clock,
  SlidersHorizontal,
  LogIn,
  Cpu,
} from 'lucide-react';
import { motion } from 'motion/react';
import { ActionCardStatus, ChatMessage, GuardianActionCard } from './types';
import { ChatSettingWidgets } from '../settings/ChatSettingWidgets';
import { cn } from '../../lib/utils';

interface MessageBubbleProps {
  message: ChatMessage;
  isLatestAssistant: boolean;
  isGenerating: boolean;
  onCopy: (content: string) => void;
  onRegenerate: () => void;
  onFeedback: (messageId: string, feedback: 'up' | 'down') => void;
  onEditResend: (messageId: string, newText: string) => void;
  onActionCardDecision: (messageId: string, status: ActionCardStatus) => void | Promise<void>;
  isSignedIn?: boolean;
  isAuthLoading?: boolean;
  onSignIn?: () => void | Promise<void>;
  isEnablingLocalAi?: boolean;
  localAiProgress?: number | null;
  onEnableLocalAi?: () => void;
}

function formatMessageTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function renderInlineFormatting(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-slate-900 dark:text-zinc-50">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return (
        <em key={idx} className="italic text-slate-500 dark:text-zinc-400">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded-md bg-slate-200/70 dark:bg-zinc-800 font-mono text-[11.5px] text-slate-800 dark:text-zinc-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function FormattedProse({ content }: { content: string }) {
  const blocks = content.split(/\n\n+/);

  return (
    <div className="space-y-2.5 text-[13.5px] leading-[1.6] text-slate-700 dark:text-zinc-200 select-text">
      {blocks.map((block, blockIdx) => {
        const lines = block.split('\n');
        const isBulletList = lines.every((l) => /^[-•]\s+/.test(l.trim()));
        const isNumberedList = lines.every((l) => /^\d+\.\s+/.test(l.trim()));

        if (isBulletList) {
          return (
            <ul key={blockIdx} className="space-y-1.5 pl-1">
              {lines.map((line, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span
                    className="w-1 h-1 rounded-full bg-emerald-500/70 mt-[9px] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="flex-1">
                    {renderInlineFormatting(line.trim().replace(/^[-•]\s+/, ''))}
                  </span>
                </li>
              ))}
            </ul>
          );
        }

        if (isNumberedList) {
          return (
            <ol key={blockIdx} className="space-y-1.5 pl-0.5">
              {lines.map((line, i) => {
                const match = line.trim().match(/^(\d+)\.\s+(.*)$/);
                return (
                  <li key={i} className="flex items-start gap-2">
                    <span className="text-[11.5px] font-semibold text-slate-400 dark:text-zinc-500 tabular-nums mt-[2px] w-4 shrink-0">
                      {match ? `${match[1]}.` : `${i + 1}.`}
                    </span>
                    <span className="flex-1">
                      {renderInlineFormatting(match ? match[2] : line)}
                    </span>
                  </li>
                );
              })}
            </ol>
          );
        }

        return (
          <p key={blockIdx} className="whitespace-pre-wrap">
            {renderInlineFormatting(block)}
          </p>
        );
      })}
    </div>
  );
}

const ActionCardBlock: React.FC<{
  card: GuardianActionCard;
  onDecision: (status: ActionCardStatus) => void | Promise<void>;
}> = ({ card, onDecision }) => {
  const [isApplying, setIsApplying] = useState(false);

  const Icon =
    card.kind === 'goal'
      ? Target
      : card.kind === 'exception'
      ? Clock
      : SlidersHorizontal;

  const handleConfirm = async () => {
    if (isApplying) return;
    setIsApplying(true);
    try {
      await onDecision('applied');
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200/85 dark:border-zinc-800 p-3.5 transition-colors">
      <div className="flex items-start gap-2.5">
        <div className="w-7 h-7 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">
          <Icon size={14} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100 leading-snug">
            {card.title}
          </div>
          <p className="text-[12px] text-slate-500 dark:text-zinc-400 leading-relaxed mt-0.5">
            {card.summary}
          </p>
          {card.meta.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums">
              {card.meta.map((item, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span>{item}</span>
                </React.Fragment>
              ))}
            </div>
          )}
          {card.status === 'failed' && card.errorMessage && (
            <p className="mt-2 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
              {card.errorMessage}
            </p>
          )}
        </div>
      </div>

      {/* Action row */}
      <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-zinc-800/80 flex items-center justify-between gap-2">
        {card.status === 'pending' ? (
          <>
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void handleConfirm()}
              className="flex-1 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isApplying ? 'Applying…' : card.primaryLabel}
            </button>
            {card.secondaryLabel && (
              <button
                type="button"
                disabled={isApplying}
                onClick={() => void onDecision('dismissed')}
                className="h-8 px-3 rounded-xl text-[12px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                {card.secondaryLabel}
              </button>
            )}
          </>
        ) : card.status === 'failed' ? (
          <>
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void handleConfirm()}
              className="flex-1 h-8 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isApplying ? 'Retrying…' : 'Retry'}
            </button>
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void onDecision('dismissed')}
              className="h-8 px-3 rounded-xl text-[12px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              Dismiss
            </button>
          </>
        ) : card.status === 'applied' ? (
          <div className="w-full flex items-center justify-between text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
              <Check size={13} />
              Applied
            </span>
            {!card.pendingTool && (
              <button
                type="button"
                onClick={() => void onDecision('pending')}
                className="text-[11.5px] font-medium text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 transition-colors cursor-pointer"
              >
                Undo
              </button>
            )}
          </div>
        ) : (
          <div className="w-full flex items-center justify-between text-[12px]">
            <span className="text-slate-400 dark:text-zinc-500">Dismissed</span>
            <button
              type="button"
              onClick={() => void onDecision('pending')}
              className="text-[11.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors cursor-pointer"
            >
              Restore
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  isLatestAssistant,
  isGenerating,
  onCopy,
  onRegenerate,
  onFeedback,
  onEditResend,
  onActionCardDecision,
  isSignedIn = false,
  isAuthLoading = false,
  onSignIn,
  isEnablingLocalAi = false,
  localAiProgress = null,
  onEnableLocalAi,
}) => {
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);

  const handleCopy = () => {
    onCopy(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleSaveEdit = () => {
    if (!editDraft.trim()) return;
    setIsEditing(false);
    onEditResend(message.id, editDraft);
  };

  // User Message
  if (message.role === 'user') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="flex flex-col items-end group"
      >
        {isEditing ? (
          <div className="w-full max-w-[92%] rounded-2xl bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-700 p-3 space-y-2.5 shadow-sm">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={3}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSaveEdit();
                }
                if (e.key === 'Escape') {
                  setIsEditing(false);
                  setEditDraft(message.content);
                }
              }}
              className="w-full bg-transparent text-[13.5px] leading-relaxed text-slate-800 dark:text-zinc-100 outline-none resize-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsEditing(false);
                  setEditDraft(message.content);
                }}
                className="px-3 py-1.5 rounded-lg text-[12px] font-medium text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                disabled={!editDraft.trim() || isGenerating}
                className="px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors cursor-pointer"
              >
                Save & resend
              </button>
            </div>
          </div>
        ) : (
          <div className="max-w-[86%] flex flex-col items-end">
            {message.contextAttachment && (
              <div className="mb-1 text-[11px] text-slate-400 dark:text-zinc-500 px-1">
                {message.contextAttachment.label} · {message.contextAttachment.detail}
              </div>
            )}
            <div className="px-3.5 py-2.5 rounded-2xl rounded-br-md bg-slate-800 dark:bg-zinc-800 text-slate-50 dark:text-zinc-100 text-[13.5px] leading-[1.55] select-text whitespace-pre-wrap break-words">
              {message.content}
            </div>
            <div className="mt-1 px-1 flex items-center gap-2 text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums">
              <button
                type="button"
                onClick={() => {
                  setEditDraft(message.content);
                  setIsEditing(true);
                }}
                disabled={isGenerating}
                aria-label="Edit message"
                title="Edit & resend"
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-slate-700 dark:hover:text-zinc-200 transition-opacity disabled:opacity-0 cursor-pointer p-0.5"
              >
                <Pencil size={11} />
              </button>
              {message.edited && <span>Edited ·</span>}
              <span>{formatMessageTime(message.timestamp)}</span>
            </div>
          </div>
        )}
      </motion.div>
    );
  }

  // Assistant Message
  const isThinking = message.status === 'streaming' && !message.content;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className="flex items-start gap-2.5 group"
    >
      <div className="w-7 h-7 rounded-xl bg-emerald-500/12 dark:bg-emerald-400/12 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">
        <Shield size={14} strokeWidth={2} />
      </div>

      <div className="min-w-0 flex-1">
        {/* Quiet unboxed metadata header */}
        <div className="flex items-center gap-1.5 mb-1 text-[11.5px]">
          <span className="font-semibold text-slate-800 dark:text-zinc-100">Guardian</span>
          <span className="text-slate-300 dark:text-zinc-700" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-400 dark:text-zinc-500 tabular-nums">
            {formatMessageTime(message.timestamp)}
          </span>
          {message.status !== 'streaming' && message.source && (
            <>
              <span
                className={cn(
                  'px-1.5 py-[1px] rounded-md text-[10px] font-medium',
                  message.source === 'on_device'
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'bg-slate-200/70 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400'
                )}
                title={
                  message.source === 'on_device'
                    ? 'Generated locally with Gemini Nano'
                    : 'Generated with Cloud Gemini'
                }
              >
                {message.source === 'on_device' ? 'Nano' : 'Cloud'}
              </span>
              {message.fallbackUsed && (
                <span
                  className="px-1.5 py-[1px] rounded-md text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-400"
                  title={message.fallbackReason || 'Used fallback AI model'}
                >
                  Fallback
                </span>
              )}
            </>
          )}
          {message.status === 'stopped' && (
            <>
              <span className="text-slate-300 dark:text-zinc-700" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-400 dark:text-zinc-500">Stopped</span>
            </>
          )}
        </div>

        {/* Message body or live tool/thinking state */}
        {isThinking ? (
          <div className="py-1.5 flex items-center gap-2" aria-label="Guardian is thinking">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400/70 dark:bg-zinc-500 animate-bounce [animation-delay:0ms]" />
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400/70 dark:bg-zinc-500 animate-bounce [animation-delay:140ms]" />
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400/70 dark:bg-zinc-500 animate-bounce [animation-delay:280ms]" />
            </div>
            {message.toolStatus && (
              <span className="text-[12px] text-slate-500 dark:text-zinc-400">
                {message.toolStatus}
              </span>
            )}
          </div>
        ) : message.error ? (
          <div className="rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/70 dark:bg-rose-500/10 px-3 py-2 text-[13px] leading-relaxed text-rose-700 dark:text-rose-300 select-text space-y-2">
            <div>{message.content}</div>
            <div className="flex flex-wrap items-center gap-2">
              {(message.onDeviceStatus === 'downloadable' ||
                message.onDeviceStatus === 'downloading') &&
                onEnableLocalAi && (
                  <button
                    type="button"
                    disabled={isEnablingLocalAi}
                    onClick={onEnableLocalAi}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-zinc-100 hover:opacity-90 disabled:opacity-60 px-3 py-1.5 text-[12px] font-semibold text-white dark:text-zinc-900 transition-opacity cursor-pointer"
                  >
                    <Cpu size={13} />
                    <span>
                      {isEnablingLocalAi
                        ? localAiProgress !== null
                          ? `Setting up Local AI (${localAiProgress}%)…`
                          : 'Setting up Local AI…'
                        : message.onDeviceStatus === 'downloading'
                        ? 'Check Local AI Progress'
                        : 'Enable Local AI'}
                    </span>
                  </button>
                )}
              {(message.errorCode === 'AUTH_REQUIRED' ||
                message.errorCode === 'APP_CHECK_REQUIRED') &&
                !isSignedIn &&
                onSignIn && (
                  <button
                    type="button"
                    disabled={isAuthLoading}
                    onClick={() => void onSignIn()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors cursor-pointer"
                  >
                    <LogIn size={13} />
                    <span>{isAuthLoading ? 'Signing in...' : 'Sign in with Google'}</span>
                  </button>
                )}
            </div>
          </div>
        ) : (
          <FormattedProse content={message.content} />
        )}

        {/* Structured decision / intent card */}
        {message.actionCard && (
          <ActionCardBlock
            card={message.actionCard}
            onDecision={(status) => onActionCardDecision(message.id, status)}
          />
        )}

        {/* Interactive setting widgets rendered directly in chat */}
        {message.settingWidgets && message.settingWidgets.length > 0 && (
          <ChatSettingWidgets settingIds={message.settingWidgets} />
        )}

        {/* Subtle message utility bar */}
        {message.status !== 'streaming' && (
          <div
            className={cn(
              'mt-2 flex items-center gap-0.5 transition-opacity duration-150',
              isLatestAssistant
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
            )}
          >
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy response"
              title={copied ? 'Copied' : 'Copy'}
              className="h-7 px-2 rounded-lg inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check size={12} className="text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">Copied</span>
                </>
              ) : (
                <Copy size={12} />
              )}
            </button>

            {isLatestAssistant && (
              <button
                type="button"
                onClick={onRegenerate}
                disabled={isGenerating}
                aria-label="Regenerate response"
                title="Regenerate"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70 transition-colors disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw size={12} />
              </button>
            )}

            <button
              type="button"
              onClick={() => onFeedback(message.id, 'up')}
              aria-label="Helpful response"
              aria-pressed={message.feedback === 'up'}
              title="Helpful"
              className={cn(
                'w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer',
                message.feedback === 'up'
                  ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10'
                  : 'text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70'
              )}
            >
              <ThumbsUp size={12} />
            </button>

            <button
              type="button"
              onClick={() => onFeedback(message.id, 'down')}
              aria-label="Not helpful"
              aria-pressed={message.feedback === 'down'}
              title="Not helpful"
              className={cn(
                'w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer',
                message.feedback === 'down'
                  ? 'text-rose-500 bg-rose-50 dark:bg-rose-500/10'
                  : 'text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800/70'
              )}
            >
              <ThumbsDown size={12} />
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
};
