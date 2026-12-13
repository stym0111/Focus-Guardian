import type { AICloudModel } from './ai/types';

export interface ScheduledBlock {
  id: string;
  startTime: string; // "HH:mm"
  endTime: string; // "HH:mm"
  days: number[]; // 0-6 (Sun-Sat)
  isActive: boolean;
}

export interface TrackedSite {
  id: string;
  domain: string;
  icon: string;
  timeSpentToday: number; // in seconds
  dailyLimit: number | null; // in seconds, null means no limit
  customDayLimits?: { [key: number]: number | null }; // 0-6: seconds
  scheduledBlocks?: ScheduledBlock[];
  isPermanentlyBlocked: boolean;
  maxSessionDuration?: number | null; // in seconds
  cooldownDuration?: number | null; // in seconds
  blockDuringFocusMode: boolean;
  blockingMethod?: 'Standard' | 'Rude' | 'Intention' | 'ScrollLock';
  streak?: number;
  percentChange?: number;
  lastVisited?: number; // timestamp
  hourlyUsage?: { [hour: number]: number }; // hour (0-23) -> seconds
  cachedIcon?: string; // Base64 data URL
  shortVideosCount?: number; // count of short videos watched today
  shortVideoPatterns?: string[]; // user-editable list of wildcards/patterns to track short videos
}

export interface FocusSession {
  isActive: boolean;
  startTime: number | null;
  endTime: number | null;
  duration: number; // in seconds
  remainingTime: number; // in seconds
  mode: 'Focus' | 'Deep Work' | 'Custom';
  isBreak?: boolean;
  breakDuration?: number;
  sessionId?: string;
  task?: string;
  taskId?: string; // Link to PomodoroTask
  strictMode?: boolean;
}

export interface UsageHistory {
  date: string; // ISO date string (or range for weekly)
  totalTime: number;
  sites: { domain: string; time: number }[];
  isWeekly?: boolean;
}

export interface FocusHistory {
  id: string;
  startTime: number;
  duration: number; // actual duration spent
  targetDuration: number; // planned duration
  mode: string;
  ruleId?: string;
  completed: boolean;
  task?: string;
  taskId?: string; // Link to PomodoroTask
}

export interface PomodoroTask {
  id: string;
  name: string;
  tags: string[];
  createdAt: number;
  targetSessions: number;
  isCompleted: boolean;
  isSeed?: boolean;
}

export type Page = 'UsageStats' | 'UsageLimits' | 'GuardianAI' | 'DeepWork' | 'RuleEditor' | 'Premium';

export interface UsageRule {
  id: string;
  name: string;
  isEnabled: boolean;
  websites: string[];
  exceptions?: Record<string, string[]>;
  isSystem?: boolean; // If true, cannot be deleted
  methods: {
    blockNow?: boolean;
    schedules?: ScheduledBlock[];
    dailyLimits?: { [key: number]: number | null }; // 0-6: seconds
    sessionLimit?: { duration: number; cooldown: number };
    manualSessionTimer?: boolean;
    challengeGate?: { sentences: string[] };
    interruptMode?: { frequencyMinutes: number; waitSeconds: number };
  };
  behavior?: {
    closeTab?: boolean;
    blockRequest?: boolean;
    showOverlay?: boolean;
    redirect?: boolean;
    gentleNudge?: boolean;
    redirectUrl?: string;
    password?: boolean;
    passwordValue?: string;
    passwordMasked?: boolean;
  };
  sharedPool: boolean;
  category?: string;
}

export interface UserProfileSharingPreferences {
  isPublic: boolean;
  shareTopSite: boolean;
}

export interface UserProfile {
  uid: string;
  displayName: string | null;
  photoURL: string | null;
  email: string | null;
  sharingPreferences: UserProfileSharingPreferences;
  totalFocusTime?: number;
  deepWorkMinutes?: number;
  friendCount?: number;
  inviteCode?: string | null;
  inviteCodeExpiresAt?: number | null;
}

export interface Friend {
  uid: string;
  displayName: string | null;
  photoURL: string | null;
  status: 'active' | 'restricted' | 'blocked' | 'pending';
  totalFocusTime: number;
  deepWorkMinutes: number;
  friendCount: number;
  isMe?: boolean;
}

export interface CustomSound {
  id: string;
  name: string;
  data: Blob;
  isBuiltIn?: boolean;
}

export interface Settings {
  strictMode: boolean;
  safeSearch: boolean;
  notifications: boolean;
  theme: 'light' | 'dark' | 'system';
  wakeHour: number; // 0-23
  sleepHour: number; // 0-23
  focusAllowedSites: string[];
  isBlockAllExceptEnabled: boolean;
  selectedSound: string;
  isSoundEnabled: boolean;
  soundVolume: number;
  isVoiceEnabled: boolean;
  voiceURI: string;
  hasSeenRatingModal: boolean;
  appUsageScore: number;
  uninstallProtection?: boolean;
  shortBreakDuration?: number;
  longBreakDuration?: number;
  longBreakInterval?: number;
  autoStartBreaks?: boolean;
  autoStartFocus?: boolean;
  voiceVolume?: number;
  stayInControl?: boolean;
  grayscaleMode?: boolean;
  askEveryTime?: boolean;
  aiInferenceMode?: 'prefer_on_device' | 'prefer_in_cloud' | 'only_on_device';
  aiCloudModel?: AICloudModel;
}

export type GuardianVerdictCode = 0 | 1 | 2;

export interface GuardianGoalSession {
  id: string;
  goal: string;
  startedAt: number;
  endsAt: number;
  durationMinutes: number;
  strictMode: boolean;
  isActive: boolean;
  breakUntil?: number | null;
}

export interface GuardianDecisionRecord {
  urlKey: string;
  domain: string;
  url: string;
  title: string;
  verdict: GuardianVerdictCode;
  source: 'on_device' | 'in_cloud' | 'override' | 'cached';
  decidedAt: number;
  expiresAt?: number;
  reason?: string;
  titleFingerprint?: string;
  contentFingerprint?: string;
}

export interface GuardianAppealContext {
  sessionId?: string;
  goal?: string;
  remainingMinutes?: number;
  endsAt?: number;
  strictMode?: boolean;
  url: string;
  domain: string;
  title: string;
  snippet?: string;
  verdict: GuardianVerdictCode;
  reason?: string;
  requestedAt: number;
  autoTriggered?: boolean;
}

export interface GuardianChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
  isStreaming?: boolean;
  source?: 'on_device' | 'in_cloud';
  toolActions?: string[];
}

export interface GuardianCompletedPending {
  sessionId: string;
  goal: string;
  startedAt: number;
  completedAt: number;
  durationMinutes: number;
  strictMode: boolean;
  breakDurationSeconds?: number;
}

export interface GuardianCelebrationStats {
  goal: string;
  durationMinutes: number;
  sessionsToday: number;
  streakDays: number;
  totalMinutesToday: number;
}

export interface GoalValidationResult {
  valid: boolean;
  reason?: string;
  fallbackAllowed?: boolean;
}

export interface TimelineSegment {
  id?: number;
  domain: string;
  startTime: number; // timestamp in MS
  endTime: number; // timestamp in MS
  date: string; // YYYY-MM-DD
}
