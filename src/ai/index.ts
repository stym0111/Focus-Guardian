export { aiService, mapInferencePreference } from './service';
export {
  ensureAppCheckInitialized,
  getAppCheckStatus,
  probeAppCheckToken,
  setAppCheckTokenFetcher,
  type AppCheckStatus,
  type AppCheckTokenFetcher,
} from './appCheck';
export {
  checkOnDeviceAvailability,
  getLocalModelDiagnostics,
  initializeLocalModel,
  type LocalModelCapabilities,
} from './localModel';
export {
  DEFAULT_CLOUD_MODEL,
  DEFAULT_INFERENCE_MODE,
  DEFAULT_VERTEX_LOCATION,
  detectExecutionContext,
  getAIRoleConfig,
  getConfiguredBackend,
  getConfiguredVertexLocation,
  isExtensionDevBuild,
  registerAIRole,
} from './config';
export {
  AIServiceError,
  type AIBackendKind,
  type AICloudModel,
  type AIConversationMessage,
  type AIExecutionContext,
  type AIGenerateRequest,
  type AIGenerateResult,
  type AIGenerateStreamCallbacks,
  type AIGenerationConfig,
  type AIInferencePreference,
  type AIRoleConfig,
  type AIRoleName,
  type AIServiceErrorCode,
  type AIUsageMetadata,
  type OnDeviceStatus,
} from './types';
