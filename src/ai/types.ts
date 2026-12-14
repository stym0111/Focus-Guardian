import type {
  Content,
  FunctionDeclaration,
  SchemaRequest,
  ThinkingConfig,
  TypedSchema,
} from 'firebase/ai';

export type AIVerdictCode = 0 | 1 | 2;

export type AIInferencePreference =
  | 'prefer_on_device'
  | 'prefer_in_cloud'
  | 'only_on_device';

export type AICloudModel =
  | 'gemini-3.5-flash-lite'
  | 'gemini-3.8-flash'
  | 'gemini-4-hydrogen'
  | (string & {});

export interface CloudModelMetadata {
  id: string;
  label: string;
  supportsThinkingBudgetZero?: boolean;
}

export interface AIRemoteModelConfig {
  defaultCloudModel: string;
  supportedCloudModels: CloudModelMetadata[];
  modelAliases: Record<string, string>;
  updatedAt: number;
}

export type AIBackendKind = 'google_ai' | 'vertex_ai';

export type InferenceRuntimeSource = 'on_device' | 'in_cloud' | 'override' | 'cached';

export type OnDeviceStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export type OnDeviceOutputLanguage = 'de' | 'en' | 'es' | 'fr' | 'ja';

export type AIRoleName = 'focus-decision' | 'guardian-chat' | 'goal-validation' | (string & {});

export type AIExecutionContext =
  | 'window'
  | 'service_worker'
  | 'offscreen'
  | 'unknown';

export interface AIGenerationConfig {
  temperature?: number;
  maxOutputTokens?: number;
  topP?: number;
  topK?: number;
  stopSequences?: string[];
  responseMimeType?: 'text/plain' | 'application/json' | 'text/x.enum';
  responseSchema?: TypedSchema | SchemaRequest;
  responseJsonSchema?: Record<string, unknown>;
  thinkingConfig?: ThinkingConfig;
}

export interface AIConversationMessage {
  role: 'user' | 'assistant' | 'model' | 'function';
  text?: string;
  content?: Content;
}

export interface AIRoleConfig {
  role: AIRoleName;
  defaultInferenceMode: AIInferencePreference;
  defaultCloudModel: AICloudModel;
  defaultSystemInstruction?: string;
  defaultGenerationConfig?: AIGenerationConfig;
  defaultTimeoutMs: number;
  defaultOnDeviceTimeoutMs?: number;
  onDeviceTopK?: number;
  onDeviceTemperature?: number;
}

export interface AIGenerateRequest {
  role: AIRoleName;
  systemInstruction?: string;
  prompt?: string;
  messages?: AIConversationMessage[];
  contents?: Content[];
  generationConfig?: AIGenerationConfig;
  responseMode?: 'text' | 'json';
  inferenceMode?: AIInferencePreference;
  cloudModel?: AICloudModel;
  backend?: AIBackendKind;
  outputLanguage?: OnDeviceOutputLanguage;
  tools?: FunctionDeclaration[];
  timeoutMs?: number;
  firstChunkTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface AIUsageMetadata {
  promptTokens?: number;
  candidatesTokens?: number;
  totalTokens?: number;
  thoughtsTokens?: number;
  cachedTokens?: number;
}

export interface AIGenerateResult<TJson = unknown> {
  text: string;
  parsedJson?: TJson;
  source: 'on_device' | 'in_cloud';
  role: AIRoleName;
  model: string;
  backend: AIBackendKind;
  latencyMs: number;
  usage?: AIUsageMetadata;
  fallbackUsed: boolean;
  fallbackReason?: string;
  rawResponse?: unknown;
}

export interface AIGenerateStreamCallbacks {
  onChunk?: (deltaText: string, accumulatedText: string) => void;
  onFallback?: (reason: string, targetSource: 'in_cloud' | 'on_device') => void;
}

export type AIServiceErrorCode =
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'AUTH_REQUIRED'
  | 'APP_CHECK_REQUIRED'
  | 'NETWORK'
  | 'INVALID_REQUEST'
  | 'UNKNOWN';

export class AIServiceError extends Error {
  readonly code: AIServiceErrorCode;
  readonly role?: AIRoleName;
  readonly causeError?: unknown;
  readonly onDeviceStatus?: OnDeviceStatus;

  constructor(
    code: AIServiceErrorCode,
    message: string,
    options?: { role?: AIRoleName; cause?: unknown; onDeviceStatus?: OnDeviceStatus }
  ) {
    super(message);
    this.name = 'AIServiceError';
    this.code = code;
    this.role = options?.role;
    this.causeError = options?.cause;
    this.onDeviceStatus = options?.onDeviceStatus;
  }
}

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
