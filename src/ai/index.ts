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
  buildLanguageModelExpectedOptions,
  checkOnDeviceAvailability,
  getLocalModelDiagnostics,
  initializeLocalModel,
  type LocalModelCapabilities,
} from './localModel';
export {
  DEFAULT_CLOUD_MODEL,
  DEFAULT_INFERENCE_MODE,
  DEFAULT_ON_DEVICE_OUTPUT_LANGUAGE,
  DEFAULT_VERTEX_LOCATION,
  SUPPORTED_ON_DEVICE_OUTPUT_LANGUAGES,
  detectExecutionContext,
  getAIRoleConfig,
  getConfiguredBackend,
  getConfiguredVertexLocation,
  isExtensionDevBuild,
  registerAIRole,
  resolveOnDeviceOutputLanguage,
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
  type OnDeviceOutputLanguage,
  type OnDeviceStatus,
} from './types';
