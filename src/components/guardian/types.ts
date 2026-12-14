import type { GuardianAppealContext } from '../../types';
import type { AIServiceErrorCode, OnDeviceStatus } from '../../ai/types';

export type GuardianMode = 'balanced' | 'strict' | 'gentle';

export type MessageRole = 'user' | 'assistant';

export type ContextIntent = 'goal' | 'urgent' | 'site-context';

export interface ContextAttachment {
  id: string;
  intent: ContextIntent;
  label: string;
  detail: string;
}

export type ActionCardKind = 'goal' | 'exception' | 'guardrail' | 'session';

export type ActionCardStatus = 'pending' | 'applied' | 'dismissed' | 'failed';

export interface GuardianActionCard {
  id: string;
  kind: ActionCardKind;
  title: string;
  summary: string;
  meta: string[];
  primaryLabel: string;
  secondaryLabel?: string;
  status: ActionCardStatus;
  errorMessage?: string;
  goalText?: string;
  pendingTool?: {
    name: string;
    args: Record<string, any>;
  };
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: number;
  status?: 'streaming' | 'complete' | 'stopped';
  toolStatus?: string;
  error?: boolean;
  errorCode?: AIServiceErrorCode;
  onDeviceStatus?: OnDeviceStatus;
  source?: 'on_device' | 'in_cloud';
  fallbackUsed?: boolean;
  fallbackReason?: string;
  contextAttachment?: ContextAttachment;
  actionCard?: GuardianActionCard;
  settingWidgets?: string[];
  toolActions?: string[];
  feedback?: 'up' | 'down' | null;
  edited?: boolean;
}

export interface ChatThread {
  id: string;
  title: string;
  updatedAt: number;
  mode: GuardianMode;
  pinnedGoal?: string;
  rollingSummary?: string;
  rollingSummaryCursorId?: string;
  pendingAppeal?: GuardianAppealContext | null;
  messages: ChatMessage[];
}

export interface StarterPrompt {
  id: string;
  title: string;
  subtitle: string;
  prompt: string;
  intent?: ContextIntent;
}
