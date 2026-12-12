import type { FunctionDeclaration } from 'firebase/ai';
import type {
  FocusHistory,
  FocusSession,
  GuardianAppealContext,
  GuardianGoalSession,
  Settings,
  TrackedSite,
  UsageHistory,
  UsageRule,
} from '../../types';
import type {
  ActionCardKind,
  ContextAttachment,
  GuardianActionCard,
  GuardianMode,
} from '../../components/guardian/types';
import type { AICloudModel, AIInferencePreference } from '../types';

export type GuardianIntentCategory =
  | 'general'
  | 'focus'
  | 'stats'
  | 'settings'
  | 'appeal'
  | 'break'
  | 'tabs'
  | 'rules';

export interface OpenTabInfo {
  id?: number;
  windowId?: number;
  title: string;
  url: string;
  domain: string;
  active: boolean;
  isFocused: boolean;
  audible?: boolean;
}

export type GuardianToolRisk = 'read_only' | 'reversible' | 'consequential';

export interface GuardianConfirmationDescriptor {
  kind: ActionCardKind;
  title: string;
  summary: string;
  meta: string[];
  primaryLabel: string;
  secondaryLabel: string;
  goalText?: string;
  pendingTool: {
    name: string;
    args: Record<string, any>;
  };
}

export interface ManageSiteRuleParams {
  operation: 'block' | 'unblock' | 'set_daily_limit' | 'remove_daily_limit';
  target: string;
  dailyLimitMinutes?: number;
  strictMode?: boolean;
}

export interface GuardianToolEnv {
  now?: () => number;
  mode?: GuardianMode;
  sites: TrackedSite[];
  history?: UsageHistory[];
  focusHistory: FocusHistory[];
  rules?: UsageRule[];
  getSites?: () => Promise<TrackedSite[]>;
  getHistory?: () => Promise<UsageHistory[]>;
  getFocusHistory?: () => Promise<FocusHistory[]>;
  getRules?: () => Promise<UsageRule[]>;
  settings: Settings | null;
  focusSession?: FocusSession | null;
  guardianSession: GuardianGoalSession | null;
  pendingAppeal?: GuardianAppealContext | null;
  getOpenTabs?: () => Promise<OpenTabInfo[]>;
  getCategory?: (domain: string) => Promise<number | undefined>;
  updateSettings: (patches: Partial<Settings>) => void | Promise<void>;
  onStartGuardianSession: (
    goal: string,
    durationMinutes: number,
    strictMode: boolean
  ) => Promise<void>;
  onEndGuardianSession: () => Promise<void>;
  onExtendGuardianSession?: (additionalMinutes: number) => Promise<void>;
  onUpdateGuardianGoal?: (newGoal: string) => Promise<void>;
  onGrantBreak: (minutes: number, reason: string) => Promise<void>;
  onOverrideSite: (
    domain: string,
    url: string | undefined,
    allow: boolean,
    durationMinutes?: number,
    reason?: string
  ) => Promise<void>;
  onManageSiteRule?: (params: ManageSiteRuleParams) => Promise<{ ok: boolean; message: string }>;
  onResolveAppeal?: (resolution: 'allowed' | 'blocked', domain: string) => Promise<void> | void;
}

export interface GuardianToolHandlerResult {
  summary: string;
  data: Record<string, any>;
}

export interface GuardianToolValidationSuccess {
  ok: true;
  args: Record<string, any>;
}

export interface GuardianToolValidationFailure {
  ok: false;
  error: string;
}

export type GuardianToolValidationResult =
  | GuardianToolValidationSuccess
  | GuardianToolValidationFailure;

export interface GuardianToolSpec {
  name: string;
  description: string;
  categories: GuardianIntentCategory[];
  riskLevel: GuardianToolRisk;
  localSignature: string;
  declaration: FunctionDeclaration;
  validateArgs: (rawArgs: Record<string, any>) => GuardianToolValidationResult;
  requiresConfirmation?: (
    validatedArgs: Record<string, any>,
    env: GuardianToolEnv
  ) => GuardianConfirmationDescriptor | null;
  execute: (
    validatedArgs: Record<string, any>,
    env: GuardianToolEnv
  ) => Promise<GuardianToolHandlerResult>;
}

export interface GuardianToolExecutionResult {
  ok: boolean;
  tool: string;
  riskLevel: GuardianToolRisk;
  summary: string;
  data: Record<string, any>;
  error?: string;
  requiresConfirmation?: boolean;
  confirmationAction?: GuardianConfirmationDescriptor;
}

export interface GuardianLiveContextSnapshot {
  goal?: string | null;
  remainingMinutes?: number | null;
  strictMode?: boolean;
  stayInControl?: boolean;
  mode?: GuardianMode;
  breakRemainingMinutes?: number | null;
  pendingAppeal?: GuardianAppealContext | null;
  attachment?: ContextAttachment;
}

export interface GuardianOrchestratorTurnInput {
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  rollingSummary?: string;
  userMessage: string;
  mode: GuardianMode;
  attachment?: ContextAttachment;
  env: GuardianToolEnv;
  inferenceMode?: AIInferencePreference;
  cloudModel?: AICloudModel;
  signal?: AbortSignal;
  confirmedAction?: { name: string; args: Record<string, any> };
  onTextUpdate?: (visibleText: string) => void;
  onToolAction?: (summary: string) => void;
  onToolStatus?: (statusText: string) => void;
}

export interface GuardianOrchestratorTurnOutput {
  text: string;
  source: 'on_device' | 'in_cloud';
  toolActions: string[];
  actionCard?: GuardianActionCard;
  aborted?: boolean;
  appealResolved?: 'allowed' | 'blocked';
  fallbackUsed?: boolean;
  fallbackReason?: string;
}
