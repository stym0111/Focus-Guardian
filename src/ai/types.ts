export type AIVerdictCode = 0 | 1 | 2 | 3;

export type AIInferencePreference =
  | 'prefer_on_device'
  | 'only_on_device'
  | 'prefer_in_cloud'
  | 'only_in_cloud';

export type InferenceRuntimeSource = 'on_device' | 'in_cloud' | 'override' | 'cached';

export type OnDeviceStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface GuardianSession {
  id: string;
  goal: string;
  startedAt: number;
  endTime: number;
  durationMinutes: number;
  strictMode: boolean;
  isActive: boolean;
  relaxUntil?: number | null;
  relaxReason?: string | null;
}

export interface TabEvaluationInput {
  url: string;
  domain: string;
  title: string;
  snippet?: string;
}

export interface TabVerdictRecord {
  urlKey: string;
  url: string;
  domain: string;
  title: string;
  verdict: AIVerdictCode;
  source: InferenceRuntimeSource;
  timestamp: number;
  reason?: string;
  overriddenByChat?: boolean;
  expiresAt?: number;
}

export interface PendingAppeal {
  tabId?: number;
  url: string;
  domain: string;
  title: string;
  snippet?: string;
  verdict: AIVerdictCode;
  createdAt: number;
  autoTriggered?: boolean;
}

export interface GuardianToolActionLog {
  tool: string;
  summary: string;
  success: boolean;
}

export interface GuardianChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  actions?: GuardianToolActionLog[];
  source?: 'on_device' | 'in_cloud';
  isStreaming?: boolean;
}
