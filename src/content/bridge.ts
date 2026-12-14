import type { AllowedUrlItem, InterruptConfig, OverlayType } from './types';
import type { GuardianCelebrationStats, GuardianCompletedPending } from '../types';

export type OverlayBundleName =
  | 'shadowHost'
  | 'focusInvite'
  | 'goalPrompt'
  | 'completionCard'
  | 'celebration'
  | 'blockscreen'
  | 'manualRules'
  | 'askEveryTime';

export interface ShadowBridge {
  getShadowRoot: () => ShadowRoot;
  hasExistingShadowRoot: () => ShadowRoot | null;
  hasVisibleUiMounted: () => boolean;
  checkAndHideHost: () => void;
  initShadowHostGuards: () => void;
  destroyShadowHost: () => void;
  lockScroll: () => void;
  unlockScroll: () => void;
  setPrimaryOverlayInput: (el: HTMLElement | null) => void;
  registerShadowKeydownHandler: (overlayId: string, handler: (e: KeyboardEvent) => void) => () => void;
}

export interface AIBlockOptionsBridge {
  goal?: string;
  strictMode?: boolean;
  autoTriggered?: boolean;
  isStreaming?: boolean;
  onAppeal?: () => void;
  onMistake?: () => void;
}

export interface OverlaysBridge {
  showBlockscreenOverlay?: (
    domain: string,
    message: string,
    type?: OverlayType,
    ruleName?: string,
    allowedUrls?: AllowedUrlItem[],
    passwordValue?: string,
    canWrapUp?: boolean,
    onWrapUpActivated?: (durationMs: number) => void,
    aiOptions?: AIBlockOptionsBridge
  ) => void;
  updateBlockscreenReason?: (reason: string, done?: boolean) => void;
  showWrapUpBanner?: (domain: string, durationMs: number) => void;
  showPreBlockWarningToast?: (domain: string, secondsLeft: number) => void;
  showAI1UnavailableToast?: (message?: string) => void;
  showChallengeGate?: (domain: string) => void;
  showManualSessionTimer?: (domain: string) => void;
  setupInterruptMode?: (config: InterruptConfig) => void;
  clearInterruptMode?: () => void;
  showGoalPromptOverlay?: (options?: { reasonText?: string; defaultStrictMode?: boolean }) => void;
  hideGoalPromptOverlay?: () => void;
  showFocusInviteCard?: (options?: { defaultStrictMode?: boolean }) => void;
  hideFocusInviteCard?: () => void;
  showCompletionCard?: (options: { pending: GuardianCompletedPending }) => void;
  hideCompletionCard?: () => void;
  showCelebrationOverlay?: (
    stats: GuardianCelebrationStats,
    options?: { defaultStrictMode?: boolean }
  ) => void;
  hideCelebrationOverlay?: () => void;
  showAskEveryTimeOverlay?: (options: {
    domain: string;
    onCommitted?: (result: { unlimited?: boolean; expiresAt?: number | null }) => void;
  }) => void;
  hideAskEveryTimeOverlay?: () => void;
}

export interface ContentRuntimeHooks {
  wrapUpEndTime: number | null;
  recheckBlocking?: () => void;
  teardown?: () => void;
  checkContextAlive?: () => boolean;
  onUiStateChange?: (hasVisibleUi: boolean) => void;
}

const g = globalThis as typeof globalThis & {
  __fgShadowBridge?: ShadowBridge;
  __fgOverlaysBridge?: OverlaysBridge;
  __fgContentHooks?: ContentRuntimeHooks;
  __fgLoadedBundles?: Set<OverlayBundleName>;
};

export function markOverlayBundleLoaded(bundle: OverlayBundleName): void {
  if (!g.__fgLoadedBundles) {
    g.__fgLoadedBundles = new Set<OverlayBundleName>();
  }
  g.__fgLoadedBundles.add(bundle);
}

export function isOverlayBundleLoaded(bundle: OverlayBundleName): boolean {
  return Boolean(g.__fgLoadedBundles?.has(bundle));
}

export function getLoadedOverlayBundles(): OverlayBundleName[] {
  return g.__fgLoadedBundles ? Array.from(g.__fgLoadedBundles) : [];
}

export function clearLoadedOverlayBundles(): void {
  g.__fgLoadedBundles?.clear();
}

export function registerShadowBridge(bridge: ShadowBridge): void {
  g.__fgShadowBridge = bridge;
}

export function getShadowBridge(): ShadowBridge | undefined {
  return g.__fgShadowBridge;
}

export function registerOverlaysBridge(partial: Partial<OverlaysBridge>): void {
  g.__fgOverlaysBridge = { ...(g.__fgOverlaysBridge || {}), ...partial };
}

export function getOverlaysBridge(): OverlaysBridge {
  return g.__fgOverlaysBridge || {};
}

export function getContentRuntimeHooks(): ContentRuntimeHooks {
  if (!g.__fgContentHooks) {
    g.__fgContentHooks = { wrapUpEndTime: null };
  }
  return g.__fgContentHooks;
}

export function getWrapUpEndTime(): number | null {
  return getContentRuntimeHooks().wrapUpEndTime;
}

export function setWrapUpEndTime(ts: number | null): void {
  getContentRuntimeHooks().wrapUpEndTime = ts;
}

export function getShadowRoot(): ShadowRoot {
  const bridge = getShadowBridge();
  if (!bridge) {
    throw new Error('[FocusGuardian] shadowHost bridge not initialized');
  }
  return bridge.getShadowRoot();
}

export function hasExistingShadowRoot(): ShadowRoot | null {
  return getShadowBridge()?.hasExistingShadowRoot() ?? null;
}

export function destroyShadowHost(): void {
  getShadowBridge()?.destroyShadowHost();
}

export function checkAndHideHost(): void {
  const bridge = getShadowBridge();
  bridge?.checkAndHideHost();
  const hasVisibleUi = bridge?.hasVisibleUiMounted?.() ?? false;
  getContentRuntimeHooks().onUiStateChange?.(hasVisibleUi);
}

export function lockScroll(): void {
  getShadowBridge()?.lockScroll();
}

export function unlockScroll(): void {
  getShadowBridge()?.unlockScroll();
}

export function setPrimaryOverlayInput(el: HTMLElement | null): void {
  getShadowBridge()?.setPrimaryOverlayInput(el);
}

export function registerShadowKeydownHandler(
  overlayId: string,
  handler: (e: KeyboardEvent) => void
): () => void {
  const bridge = getShadowBridge();
  if (!bridge) return () => {};
  return bridge.registerShadowKeydownHandler(overlayId, handler);
}

export function removeOverlayById(id: string): void {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const el = root.getElementById(id);
  if (el) {
    el.remove();
    checkAndHideHost();
  }
}

export function requestOverlayInjection(bundles: OverlayBundleName[]): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.runtime?.sendMessage) {
    if (typeof chrome !== 'undefined' && !chrome.runtime?.id) {
      getContentRuntimeHooks().teardown?.();
    }
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { type: 'INJECT_OVERLAY_MODULES', bundles },
        (res?: { ok?: boolean }) => {
          if (chrome.runtime?.lastError) {
            resolve(false);
          } else {
            resolve(Boolean(res?.ok));
          }
        }
      );
    } catch {
      getContentRuntimeHooks().teardown?.();
      resolve(false);
    }
  });
}

export function openGoalPromptLazily(defaultStrictMode: boolean = false): void {
  const overlays = getOverlaysBridge();
  if (overlays.showGoalPromptOverlay) {
    overlays.showGoalPromptOverlay({ defaultStrictMode });
    return;
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage(
        { type: 'GUARDIAN_OPEN_GOAL_PROMPT', defaultStrictMode },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    } catch {
      getContentRuntimeHooks().teardown?.();
    }
  } else if (typeof chrome !== 'undefined' && !chrome.runtime?.id) {
    getContentRuntimeHooks().teardown?.();
  }
}
