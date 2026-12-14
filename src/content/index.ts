import {
  isDomainMatch,
  getDomainFromUrl,
  isEligibleWebUrl,
  normalizeGuardianUrl,
} from '../lib/urlUtils';
import { isUrlMatch } from '../lib/matcher';
import { AllowedUrlItem, InterruptConfig, OverlayType } from './types';
import {
  checkAndHideHost,
  clearLoadedOverlayBundles,
  destroyShadowHost,
  getContentRuntimeHooks,
  getLoadedOverlayBundles,
  getOverlaysBridge,
  getShadowBridge,
  getWrapUpEndTime,
  hasExistingShadowRoot,
  removeOverlayById,
  requestOverlayInjection,
  type OverlayBundleName,
} from './bridge';
import { checkShortVideos } from './shorts';

// Detect extension environment
const IS_EXTENSION =
  typeof chrome !== 'undefined' &&
  (!!chrome.runtime?.id || window.location.protocol === 'chrome-extension:');

const CONTENT_SCRIPT_STATE_KEY = '__fgContentScriptState';
type ContentScriptGlobalState = {
  initialized: boolean;
  invalidated: boolean;
};

let isContextInvalidated = false;
let lifecycleAbortController: AbortController | null = null;
let uiInteractionAbortController: AbortController | null = null;
let lifecyclePort: chrome.runtime.Port | null = null;
let titleObserver: MutationObserver | null = null;
let messageListenerRef:
  | ((
      message: any,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: any) => void
    ) => boolean | void)
  | null = null;
let storageListenerRef:
  | ((changes: { [key: string]: chrome.storage.StorageChange }) => void)
  | null = null;

// Page lifecycle & state
const pageLoadTimestamp = Date.now();
let wasPageEverAllowed = false;

function normalizeTitleForCompare(raw: string): string {
  return (raw || '').replace(/^\(\d+\+?\)\s*/g, '').replace(/\s+/g, ' ').trim();
}

let lastEvaluatedUrlKey =
  typeof window !== 'undefined'
    ? normalizeGuardianUrl(window.location.href, getDomainFromUrl(window.location.href) || '')
    : '';
let lastObservedTitle = typeof document !== 'undefined' ? normalizeTitleForCompare(document.title || '') : '';
let guardianEvalTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSpaNav = false;
let hasSpaNavigated = false;
let spaPreNavTitle = '';
let spaPreNavHeading = '';
let initialPageMetaDesc: string | null = null;
let isAIBlockedOnPage = false;
let activeAIBlockStreamId: string | null = null;
let activeAIBlockReason = '';
let pendingStreamUpdate: { streamId: string | null; reason: string; done: boolean } | null = null;
let isGrayscaleActive = false;
let askEveryTimeExpiryTimer: ReturnType<typeof setTimeout> | null = null;
let sitePolicyEvalSeq = 0;

const GRAYSCALE_LAYER_ID = 'fg-grayscale-layer';

function hasAnyInjectedUiActive(): boolean {
  return isGrayscaleActive || Boolean(getShadowBridge()?.hasVisibleUiMounted?.());
}

function disconnectLifecyclePort() {
  if (lifecyclePort) {
    try {
      lifecyclePort.disconnect();
    } catch {
      // Ignore disconnect errors on invalidated context
    }
    lifecyclePort = null;
  }
}

function detachUiInteractionWatchers() {
  if (uiInteractionAbortController) {
    uiInteractionAbortController.abort();
    uiInteractionAbortController = null;
  }
}

function syncActiveUiLifecycleWatchers() {
  if (isContextInvalidated) {
    disconnectLifecyclePort();
    detachUiInteractionWatchers();
    return;
  }

  const active = hasAnyInjectedUiActive();
  if (!active) {
    disconnectLifecyclePort();
    detachUiInteractionWatchers();
    return;
  }

  // Only attach passive interaction listeners while UI/grayscale is mounted.
  if (!uiInteractionAbortController && typeof document !== 'undefined') {
    uiInteractionAbortController = new AbortController();
    const onInteraction = () => {
      checkExtensionContextAlive();
    };
    document.addEventListener('pointerdown', onInteraction, {
      capture: true,
      passive: true,
      signal: uiInteractionAbortController.signal,
    });
    document.addEventListener('keydown', onInteraction, {
      capture: true,
      passive: true,
      signal: uiInteractionAbortController.signal,
    });
  }

  // Open a passive port only while UI is active so uninstall while SW is awake hides UI immediately.
  // If SW later goes idle, onDisconnect sees chrome.runtime.id is still valid and does NOT reconnect.
  if (!lifecyclePort && typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.connect) {
    try {
      const port = chrome.runtime.connect({ name: 'fg-lifecycle' });
      lifecyclePort = port;
      port.onDisconnect.addListener(() => {
        if (lifecyclePort === port) {
          lifecyclePort = null;
        }
        checkExtensionContextAlive();
      });
    } catch {
      checkExtensionContextAlive();
    }
  }
}

function cleanupOrphanedDomArtifacts() {
  if (typeof document === 'undefined') return;
  document
    .querySelectorAll('focus-guard-host, #fg-grayscale-layer, #fg-loading-veil')
    .forEach((el) => el.remove());
}

function teardownOnContextInvalidated() {
  if (isContextInvalidated) return;
  isContextInvalidated = true;

  const g = globalThis as typeof globalThis & {
    [CONTENT_SCRIPT_STATE_KEY]?: ContentScriptGlobalState;
  };
  if (g[CONTENT_SCRIPT_STATE_KEY]) {
    g[CONTENT_SCRIPT_STATE_KEY]!.invalidated = true;
  }

  disconnectLifecyclePort();
  detachUiInteractionWatchers();

  if (guardianEvalTimer) {
    clearTimeout(guardianEvalTimer);
    guardianEvalTimer = null;
  }
  clearAskEveryTimeExpiry();

  if (titleObserver) {
    titleObserver.disconnect();
    titleObserver = null;
  }

  if (lifecycleAbortController) {
    lifecycleAbortController.abort();
    lifecycleAbortController = null;
  }

  cleanupAllInjectedUi();
  destroyShadowHost();
  clearLoadedOverlayBundles();
  cleanupOrphanedDomArtifacts();

  if (typeof chrome !== 'undefined') {
    if (messageListenerRef && chrome.runtime?.onMessage?.removeListener) {
      try {
        chrome.runtime.onMessage.removeListener(messageListenerRef);
      } catch {
        // Ignore invalidated context errors
      }
    }
    if (storageListenerRef && chrome.storage?.onChanged?.removeListener) {
      try {
        chrome.storage.onChanged.removeListener(storageListenerRef);
      } catch {
        // Ignore invalidated context errors
      }
    }
  }
  messageListenerRef = null;
  storageListenerRef = null;
}

function checkExtensionContextAlive(): boolean {
  if (isContextInvalidated) return false;
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      return true;
    }
  } catch {
    // Context invalidated
  }
  teardownOnContextInvalidated();
  return false;
}

function setGrayscaleLayer(enabled: boolean) {
  isGrayscaleActive = enabled;
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(GRAYSCALE_LAYER_ID);
  if (!enabled) {
    existing?.remove();
    syncActiveUiLifecycleWatchers();
    return;
  }
  const rootEl = document.documentElement;
  if (!rootEl) return;
  if (!existing) {
    const layer = document.createElement('div');
    layer.id = GRAYSCALE_LAYER_ID;
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText =
      'position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;' +
      'pointer-events:none !important;user-select:none !important;z-index:2147483645 !important;' +
      'background:transparent !important;backdrop-filter:grayscale(100%) !important;' +
      '-webkit-backdrop-filter:grayscale(100%) !important;display:block !important;';
    rootEl.appendChild(layer);
  }
  syncActiveUiLifecycleWatchers();
}

function dismissAskEveryTimeForBlock() {
  const existing = hasExistingShadowRoot()?.getElementById('focus-ask-everytime-overlay');
  if (existing instanceof HTMLElement) {
    existing.dataset.suppressMediaRestore = 'true';
  }
  removeOverlayById('focus-ask-everytime-overlay');
}

function clearAskEveryTimeExpiry() {
  if (askEveryTimeExpiryTimer) {
    clearTimeout(askEveryTimeExpiryTimer);
    askEveryTimeExpiryTimer = null;
  }
}

function scheduleAskEveryTimeExpiry(domain: string, expiresAt: number) {
  clearAskEveryTimeExpiry();
  const delayMs = Math.max(250, expiresAt - Date.now());
  askEveryTimeExpiryTimer = setTimeout(() => {
    askEveryTimeExpiryTimer = null;
    if (!checkExtensionContextAlive() || !chrome.runtime?.sendMessage) return;
    try {
      chrome.runtime.sendMessage(
        { type: 'ASK_EVERYTIME_TIMER_EXPIRED', domain },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    } catch {
      teardownOnContextInvalidated();
    }
  }, delayMs);
}

function hasHigherPriorityOverlayMounted(): boolean {
  const root = hasExistingShadowRoot();
  return (
    isAIBlockedOnPage ||
    Boolean(root?.getElementById('focus-blockscreen-overlay')) ||
    Boolean(root?.getElementById('focus-challenge-gate')) ||
    Boolean(root?.getElementById('focus-session-timer')) ||
    Boolean(root?.getElementById('focus-goal-prompt-overlay')) ||
    Boolean(root?.getElementById('focus-celebration-overlay'))
  );
}

function evaluateSitePolicies() {
  if (!IS_EXTENSION || !checkExtensionContextAlive() || !chrome.runtime?.sendMessage) return;
  if (typeof window !== 'undefined' && window.top !== window.self) return;
  const evalSeq = ++sitePolicyEvalSeq;
  const href = window.location.href;
  if (!isEligibleWebUrl(href)) {
    setGrayscaleLayer(false);
    clearAskEveryTimeExpiry();
    removeOverlayById('focus-ask-everytime-overlay');
    return;
  }

  const domain = getDomain();
  const requestUrl = href;

  try {
    chrome.runtime.sendMessage(
      {
        type: 'CHECK_SITE_POLICIES',
        url: requestUrl,
        domain,
      },
      (res) => {
        if (!checkExtensionContextAlive() || chrome.runtime?.lastError || !res) return;
        if (evalSeq !== sitePolicyEvalSeq || window.location.href !== requestUrl) return;

        setGrayscaleLayer(Boolean(res.grayscale));

        if (res.activeAllowance && !res.activeAllowance.unlimited && res.activeAllowance.expiresAt) {
          scheduleAskEveryTimeExpiry(domain, res.activeAllowance.expiresAt);
        } else {
          clearAskEveryTimeExpiry();
        }

        if (res.shouldAskEveryTime && !hasHigherPriorityOverlayMounted()) {
          void ensureOverlayLoaded('askEveryTime', () => Boolean(getOverlaysBridge().showAskEveryTimeOverlay)).then((ok) => {
            if (
              !ok ||
              isContextInvalidated ||
              evalSeq !== sitePolicyEvalSeq ||
              window.location.href !== requestUrl ||
              hasHigherPriorityOverlayMounted()
            ) {
              return;
            }
            getOverlaysBridge().showAskEveryTimeOverlay?.({
              domain,
              onCommitted: (result) => {
                if (!result.unlimited && result.expiresAt) {
                  scheduleAskEveryTimeExpiry(domain, result.expiresAt);
                }
              },
            });
          });
        } else {
          removeOverlayById('focus-ask-everytime-overlay');
        }
      }
    );
  } catch {
    teardownOnContextInvalidated();
  }
}

export function getDomain(): string {
  return getDomainFromUrl(window.location.href) || window.location.hostname.replace('www.', '');
}

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  const closestHidden = el.closest('[hidden], [aria-hidden="true"]');
  if (closestHidden) return false;
  return true;
}

function readMetaDescription(): string {
  return (
    document.querySelector('meta[name="description"]')?.getAttribute('content') ||
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function readPrimaryHeading(): string {
  const h1Candidates = document.querySelectorAll('ytd-watch-metadata h1, #title h1, article h1, main h1, h1');
  for (const el of Array.from(h1Candidates)) {
    if (!isElementVisible(el)) continue;
    const h1Text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (h1Text.length >= 3) {
      return h1Text.slice(0, 110);
    }
  }
  return '';
}

function isTransientSpaTitle(normalizedTitle: string, urlStr: string): boolean {
  if (!normalizedTitle) return true;
  const lower = normalizedTitle.toLowerCase();
  if (/^(loading\.{0,3}|new tab|untitled)$/i.test(lower)) return true;
  try {
    const parsed = new URL(urlStr);
    if (
      parsed.hostname.includes('youtube.com') &&
      lower === 'youtube' &&
      parsed.pathname !== '/' &&
      parsed.pathname !== ''
    ) {
      return true;
    }
  } catch {
    // Ignore URL parse errors
  }
  return false;
}

/**
 * Fast, zero-reflow context (URL, domain, title, plus cheap h1 & meta description)
 * so ~90% of pages resolve in a single AI1 pass without needing a Stage-2 round-trip.
 */
function extractQuickPageContext() {
  const url = window.location.href;
  const domain = getDomain();
  const rawTitle = (document.title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const normTitle = normalizeTitleForCompare(rawTitle);
  const isStaleSpaTitle =
    pendingSpaNav && Boolean(spaPreNavTitle) && normTitle === spaPreNavTitle;
  const title = isStaleSpaTitle ? '' : rawTitle;

  let headings = '';
  let snippet = '';
  try {
    if (!isStaleSpaTitle) {
      const h1Text = readPrimaryHeading();
      const isStaleSpaHeading =
        hasSpaNavigated && Boolean(spaPreNavHeading) && h1Text === spaPreNavHeading;
      if (h1Text && !isStaleSpaHeading && h1Text.toLowerCase() !== title.toLowerCase()) {
        headings = h1Text;
      }
    }

    const metaDesc = readMetaDescription().slice(0, 160);
    if (!hasSpaNavigated && initialPageMetaDesc === null) {
      initialPageMetaDesc = metaDesc;
    }
    const isStaleSpaMeta =
      hasSpaNavigated && initialPageMetaDesc !== null && metaDesc === initialPageMetaDesc;
    if (metaDesc && !isStaleSpaMeta && !isStaleSpaTitle) {
      snippet = metaDesc;
    }
  } catch {
    headings = '';
    snippet = '';
  }

  return { url, domain, title, headings, snippet };
}

/**
 * Extracts fuller visible page details (headings + truncated textContent)
 * only when AI requests additional context beyond URL, title, and metadata.
 */
function extractPageContext() {
  const { url, domain, title } = extractQuickPageContext();
  const isStaleSpaTitle =
    pendingSpaNav &&
    Boolean(spaPreNavTitle) &&
    normalizeTitleForCompare(document.title || '') === spaPreNavTitle;
  let headings = '';
  let snippet = '';
  try {
    if (!isStaleSpaTitle) {
      const headingParts: string[] = [];
      const seenHeadings = new Set<string>();
      const headingSelectors = [
        'ytd-watch-metadata h1',
        '#title h1',
        'article h1',
        'main h1',
        'h1',
        'h2',
        'h3',
      ];
      for (const sel of headingSelectors) {
        const candidates = document.querySelectorAll(sel);
        for (const el of Array.from(candidates)) {
          if (!isElementVisible(el)) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          const isStaleHeading =
            hasSpaNavigated && Boolean(spaPreNavHeading) && txt === spaPreNavHeading;
          if (txt.length >= 3 && !isStaleHeading && !seenHeadings.has(txt.toLowerCase())) {
            seenHeadings.add(txt.toLowerCase());
            headingParts.push(txt.slice(0, 90));
            if (headingParts.length >= 3) break;
          }
        }
        if (headingParts.length >= 3) break;
      }
      headings = headingParts.join(' | ').slice(0, 220);
    }

    const parts: string[] = [];
    const metaDesc = readMetaDescription();
    const isStaleSpaMeta =
      hasSpaNavigated && initialPageMetaDesc !== null && metaDesc === initialPageMetaDesc;
    if (metaDesc && !isStaleSpaMeta && !isStaleSpaTitle) {
      parts.push(metaDesc);
    }

    let primaryText = '';
    const mainCandidates = document.querySelectorAll('ytd-watch-metadata, main, article, [role="main"]');
    for (const el of Array.from(mainCandidates)) {
      if (!isElementVisible(el)) continue;
      if (hasSpaNavigated && spaPreNavHeading && el.tagName.toLowerCase() === 'ytd-watch-metadata') {
        const h1 = el.querySelector('h1');
        const h1Text = (h1?.textContent || '').replace(/\s+/g, ' ').trim();
        if (h1Text === spaPreNavHeading) {
          continue;
        }
      }
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length >= 25) {
        primaryText = txt;
        break;
      }
    }

    if (!primaryText && !isStaleSpaTitle) {
      primaryText = (document.body?.innerText || document.body?.textContent || '').replace(/\s+/g, ' ').trim();
    }
    if (primaryText) {
      parts.push(primaryText);
    }

    const rawText = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (rawText) {
      snippet = rawText.split(' ').filter(Boolean).slice(0, 95).join(' ').slice(0, 540);
    }
  } catch {
    headings = '';
    snippet = '';
  }
  return { url, domain, title, headings, snippet };
}

function cleanupAllInjectedUi() {
  setGrayscaleLayer(false);
  clearAskEveryTimeExpiry();
  clearManualOverlaysIfMounted();
  clearAIBlockOverlay();
  hideTransientCards();
  removeOverlayById('focus-goal-prompt-overlay');
  removeOverlayById('focus-ask-everytime-overlay');
  removeOverlayById('focus-celebration-overlay');
  removeOverlayById('focus-wrapup-banner');
  removeOverlayById('focus-preblock-toast');
  removeOverlayById('focus-ai1-unavailable-toast');
  if (typeof document !== 'undefined') {
    document.getElementById('fg-loading-veil')?.remove();
  }
}

function scheduleGuardianEvaluation(delayMs: number = 250, forceRecheck: boolean = false) {
  if (!IS_EXTENSION || !checkExtensionContextAlive() || !chrome.runtime?.sendMessage) return;
  const href = window.location.href;
  if (!isEligibleWebUrl(href)) {
    if (guardianEvalTimer) {
      clearTimeout(guardianEvalTimer);
      guardianEvalTimer = null;
    }
    hideTransientCards();
    removeOverlayById('focus-goal-prompt-overlay');
    clearAIBlockOverlay();
    return;
  }
  if (guardianEvalTimer) clearTimeout(guardianEvalTimer);
  guardianEvalTimer = setTimeout(() => {
    if (!checkExtensionContextAlive()) return;
    pendingSpaNav = false;
    const ctx = extractQuickPageContext();
    if (!isEligibleWebUrl(ctx.url)) return;
    try {
      chrome.runtime.sendMessage(
        {
          type: 'EVALUATE_TAB_GUARDIAN',
          ...ctx,
          forceRecheck,
        },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    } catch {
      teardownOnContextInvalidated();
    }
  }, delayMs);
}

function showLoadingVeil(): () => void {
  const rootEl = document.documentElement;
  if (!rootEl || hasExistingShadowRoot()?.getElementById('focus-blockscreen-overlay')) {
    return () => {};
  }
  let veil = document.getElementById('fg-loading-veil');
  if (!veil) {
    veil = document.createElement('div');
    veil.id = 'fg-loading-veil';
    veil.style.cssText =
      'position:fixed;inset:0;z-index:2147483646;background:#0a0b0f;pointer-events:auto;';
    rootEl.appendChild(veil);
  }
  return () => {
    document.getElementById('fg-loading-veil')?.remove();
  };
}

async function ensureOverlayLoaded(bundle: OverlayBundleName, readyCheck: () => boolean): Promise<boolean> {
  if (getShadowBridge() && readyCheck()) {
    return true;
  }
  return requestOverlayInjection([bundle]);
}

function clearManualOverlaysIfMounted() {
  getOverlaysBridge().clearInterruptMode?.();
  if (!isAIBlockedOnPage && hasExistingShadowRoot()) {
    removeOverlayById('focus-blockscreen-overlay');
    removeOverlayById('focus-challenge-gate');
    removeOverlayById('focus-session-timer');
  }
}

function hideTransientCards() {
  removeOverlayById('focus-invite-card');
  removeOverlayById('focus-completion-card');
}

function clearAIBlockOverlay() {
  const wasAIBlocked = isAIBlockedOnPage;
  isAIBlockedOnPage = false;
  activeAIBlockStreamId = null;
  activeAIBlockReason = '';
  pendingStreamUpdate = null;
  const root = hasExistingShadowRoot();
  if (root) {
    root.querySelectorAll('#focus-blockscreen-overlay').forEach((el) => {
      const overlayType = (el as HTMLElement).dataset?.overlayType;
      if (wasAIBlocked || overlayType === 'ai-block') {
        el.remove();
      }
    });
    checkAndHideHost();
  }
}

/**
 * Main evaluation function.
 * Evaluates whether current page should be blocked, limited, challenged, or allowed.
 */
export async function checkBlocking() {
  if (!IS_EXTENSION || !checkExtensionContextAlive() || !chrome.storage?.local) return;

  const currentUrl = window.location.href;
  const domain = getDomain();

  // Skip internal schemes and sensitive auth/payment/bank/gov/vault URLs
  if (!isEligibleWebUrl(currentUrl)) {
    cleanupAllInjectedUi();
    return;
  }

  const wrapUpEndTime = getWrapUpEndTime();

  // 1. Short videos interceptor (YouTube Shorts, IG Reels, etc.)
  checkShortVideos(IS_EXTENSION, wrapUpEndTime);

  // If 2-minute wrap-up is currently active, bypass overlay to let user save work
  if (wrapUpEndTime && Date.now() < wrapUpEndTime) {
    removeOverlayById('focus-blockscreen-overlay');
    return;
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const wrapUpStorageKey = `wrapup_used_${domain}_${todayStr}`;

  try {
    chrome.storage.local.get(
      [
        'blockedByOverlay',
        'blockedByGentleNudge',
        'rules',
        'isFocusModeActive',
        'isBlockAllExceptEnabled',
        'focusAllowedSites',
        'cooldowns',
        'temporaryUnblocks',
        'sessionStarts',
        'focusSession',
        `manual_session_${domain}`,
        wrapUpStorageKey,
      ],
      async (result) => {
        if (!checkExtensionContextAlive() || !result) return;
      const blockedByOverlay = (result.blockedByOverlay as string[]) || [];
      const rules = (result.rules as any[]) || [];
      const isFocusActive = Boolean(result.isFocusModeActive);
      const isStrictFocus = Boolean(result.isBlockAllExceptEnabled);
      const allowedSites = (result.focusAllowedSites as string[]) || [];
      const cooldowns = (result.cooldowns as { [d: string]: number }) || {};
      const temporaryUnblocks = (result.temporaryUnblocks as { [d: string]: number }) || {};
      const sessionStarts = (result.sessionStarts as { [d: string]: number }) || {};
      const manualSessionDuration = result[`manual_session_${domain}`] as number | undefined;
      const isWrapUpAlreadyUsedToday = Boolean(result[wrapUpStorageKey]);

      // Fast-Bailout Check: zero overlay/styles overhead on normal websites
      const activeRulesForDomain = rules.filter(
        (r) => r.isEnabled && r.websites && r.websites.some((w: string) => isDomainMatch(w, domain))
      );
      const isDomainInOverlay = blockedByOverlay.some((d) => isDomainMatch(d, domain));
      const isFocusCandidate = isFocusActive && isStrictFocus;

      if (!isFocusCandidate && !isDomainInOverlay && activeRulesForDomain.length === 0) {
        wasPageEverAllowed = true;
        clearManualOverlaysIfMounted();
        return;
      }

      // Check exceptions
      const allowedUrls: AllowedUrlItem[] = [];
      const isUrlExcepted = rules.some(
        (r: any) =>
          r.isEnabled &&
          r.websites &&
          r.websites.some((w: string) => isDomainMatch(w, domain)) &&
          r.exceptions &&
          Object.keys(r.exceptions).some((domainKey) => {
            if (isDomainMatch(domainKey, domain)) {
              r.exceptions[domainKey].forEach((e: string) => {
                let name = '';
                let urlStr = e;
                const match = e.match(/^(.*?)\s*\((.*?)\)$/);
                if (match) {
                  urlStr = match[1].trim();
                  name = match[2].trim();
                }
                const cleanUrl = urlStr.replace(/\*/g, '');
                allowedUrls.push({ url: cleanUrl, name: name || cleanUrl });
              });
              return r.exceptions[domainKey].some((e: string) => {
                let eUrl = e;
                const match = e.match(/^(.*?)\s*\((.*?)\)$/);
                if (match) eUrl = match[1].trim();
                return isUrlMatch(eUrl, currentUrl);
              });
            }
            return false;
          })
      );

      if (isUrlExcepted) {
        wasPageEverAllowed = true;
        clearManualOverlaysIfMounted();
        return;
      }

      // Check password unlocked state
      try {
        chrome.runtime.sendMessage({ type: 'CHECK_PASSWORD_UNLOCKED', host: window.location.hostname }, async (resp) => {
          if (!checkExtensionContextAlive()) return;
          if (!chrome.runtime.lastError && resp && resp.unlocked) {
            wasPageEverAllowed = true;
            clearManualOverlaysIfMounted();
            return;
          }

        let needsOverlay = false;
        let overlayMessage = '';
        let overlayType: OverlayType = 'rule';
        let overlayRuleName = '';
        let interruptConfig: InterruptConfig | null = null;
        let needsChallengeGate = false;
        let needsManualSessionTimer = false;

        // 0. Check Focus Mode (Strict)
        if (isFocusActive && isStrictFocus) {
          const isAllowed = allowedSites.some((s) => isDomainMatch(s, domain));
          if (!isAllowed) {
            needsOverlay = true;
            overlayMessage =
              chrome?.i18n?.getMessage('csDeepWorkActive') ||
              'Deep Work mode is active. This site is not on your allowed list.';
            overlayType = 'focus';
          }
        }

        // 1. Check Standard Rules / Cooldowns
        if (!needsOverlay) {
          if (activeRulesForDomain.length > 0) {
            overlayRuleName = activeRulesForDomain[0].name;
          }

          if (blockedByOverlay.some((d) => isDomainMatch(d, domain))) {
            needsOverlay = true;
            const matchedDomain = blockedByOverlay.find((d) => isDomainMatch(d, domain)) || domain;
            const cooldownKey = Object.keys(cooldowns).find(
              (c) => isDomainMatch(matchedDomain, c) || isDomainMatch(c, domain)
            );
            const isCooldown = cooldownKey && cooldowns[cooldownKey] > Date.now();
            overlayMessage = isCooldown
              ? chrome?.i18n?.getMessage('csSiteForcedCooldown') || 'This site is on a forced cooldown.'
              : chrome?.i18n?.getMessage('csSiteBlockedRules') || 'This site is currently blocked by your focus rules.';
            overlayType = isCooldown ? 'cooldown' : 'rule';
          }
        }

        // 2. Check Specific Methods
        if (!needsOverlay) {
          for (const rule of activeRulesForDomain) {
            if (rule.methods?.interruptMode) {
              interruptConfig = rule.methods.interruptMode;
            }

            if (rule.methods?.challengeGate) {
              const isTemporarilyUnblocked =
                temporaryUnblocks[domain] && temporaryUnblocks[domain] > Date.now();
              if (!isTemporarilyUnblocked) {
                needsChallengeGate = true;
                needsOverlay = true;
                break;
              }
            }

            if (rule.methods?.manualSessionTimer) {
              const sessionStart = sessionStarts[domain];
              const hasActiveManualSession =
                sessionStart &&
                manualSessionDuration &&
                Date.now() - sessionStart < manualSessionDuration * 1000;

              if (!hasActiveManualSession) {
                needsManualSessionTimer = true;
                needsOverlay = true;
                break;
              }
            }
          }
        }

        if (!needsOverlay) {
          wasPageEverAllowed = true;
        }

        // Lazily inject & display Challenge Gate or Manual Session Timer
        if (needsChallengeGate || needsManualSessionTimer) {
          const removeVeil = showLoadingVeil();
          try {
            const loaded = await ensureOverlayLoaded(
              'manualRules',
              () => Boolean(getOverlaysBridge().showChallengeGate && getOverlaysBridge().showManualSessionTimer)
            );
            if (loaded) {
              dismissAskEveryTimeForBlock();
              if (needsChallengeGate) {
                getOverlaysBridge().showChallengeGate?.(domain);
              } else if (needsManualSessionTimer) {
                getOverlaysBridge().showManualSessionTimer?.(domain);
              }
            }
          } finally {
            removeVeil();
          }
        }

        // Lazily inject & display primary blockscreen overlay
        if (needsOverlay && overlayMessage) {
          const removeVeil = showLoadingVeil();
          try {
            const loaded = await ensureOverlayLoaded(
              'blockscreen',
              () => Boolean(getOverlaysBridge().showBlockscreenOverlay)
            );
            if (loaded) {
              dismissAskEveryTimeForBlock();
              const passwordRule = activeRulesForDomain.find(
                (r) => r.behavior?.password === true && r.behavior?.passwordValue
              );
              const activePasswordValue = passwordRule ? passwordRule.behavior?.passwordValue : '';
              const isInFlightSession = wasPageEverAllowed || Date.now() - pageLoadTimestamp >= 15000;
              const canWrapUp = isInFlightSession && !isWrapUpAlreadyUsedToday;

              getOverlaysBridge().showBlockscreenOverlay?.(
                domain,
                overlayMessage,
                overlayType,
                overlayRuleName,
                allowedUrls,
                activePasswordValue,
                canWrapUp,
                (wrapUpDurationMs) => {
                  chrome.storage.local.set({ [wrapUpStorageKey]: true }, () => {
                    getOverlaysBridge().showWrapUpBanner?.(domain, wrapUpDurationMs);
                  });
                }
              );
            }
          } finally {
            removeVeil();
          }
        }

        // Manage Interrupt Timer lazily
        if (interruptConfig) {
          const loaded = await ensureOverlayLoaded(
            'manualRules',
            () => Boolean(getOverlaysBridge().setupInterruptMode)
          );
          if (loaded) {
            getOverlaysBridge().setupInterruptMode?.(interruptConfig);
          }
        } else {
          getOverlaysBridge().clearInterruptMode?.();
        }

          // Safe cleanup if no manual overlay required (preserve active AI1 blockscreen)
          if (!needsOverlay && !isAIBlockedOnPage && hasExistingShadowRoot()) {
            removeOverlayById('focus-blockscreen-overlay');
            removeOverlayById('focus-challenge-gate');
            removeOverlayById('focus-session-timer');
          }
        });
      } catch {
        teardownOnContextInvalidated();
      }
    }
  );
  } catch {
    teardownOnContextInvalidated();
  }
}

// ==========================================
// INITIALIZATION & EVENT-DRIVEN NAVIGATION
// ==========================================

function initContentScript() {
  if (!IS_EXTENSION || !checkExtensionContextAlive()) return;

  const g = globalThis as typeof globalThis & {
    [CONTENT_SCRIPT_STATE_KEY]?: ContentScriptGlobalState;
  };
  const existingState = g[CONTENT_SCRIPT_STATE_KEY];
  if (existingState?.initialized && !existingState.invalidated) {
    return;
  }
  g[CONTENT_SCRIPT_STATE_KEY] = { initialized: true, invalidated: false };
  isContextInvalidated = false;

  // Clear any leftover DOM artifacts from a previously uninstalled/reloaded extension instance
  cleanupOrphanedDomArtifacts();

  lifecycleAbortController = new AbortController();
  const { signal } = lifecycleAbortController;

  const hooks = getContentRuntimeHooks();
  hooks.recheckBlocking = () => {
    if (!checkExtensionContextAlive()) return;
    void checkBlocking();
  };
  hooks.teardown = () => {
    teardownOnContextInvalidated();
  };
  hooks.checkContextAlive = () => checkExtensionContextAlive();
  hooks.onUiStateChange = () => {
    syncActiveUiLifecycleWatchers();
  };

  void checkBlocking();
  evaluateSitePolicies();
  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        if (!checkExtensionContextAlive()) return;
        if (initialPageMetaDesc === null) {
          initialPageMetaDesc = readMetaDescription();
        }
        if (isGrayscaleActive) setGrayscaleLayer(true);
        scheduleGuardianEvaluation(200);
      },
      { once: true, signal }
    );
  } else {
    if (initialPageMetaDesc === null) {
      initialPageMetaDesc = readMetaDescription();
    }
    scheduleGuardianEvaluation(200);
  }

  // Ensure transient cards hide on hidden tabs and detect uninstall/invalidation without polling
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!checkExtensionContextAlive()) return;
      if (document.hidden) {
        hideTransientCards();
      }
    },
    { signal }
  );

  window.addEventListener(
    'focus',
    () => {
      checkExtensionContextAlive();
    },
    { signal }
  );

  const handleObservedUrlTransition = (preserveAIBlockDuringRecheck: boolean) => {
    const href = window.location.href;
    if (!isEligibleWebUrl(href)) {
      lastEvaluatedUrlKey = normalizeGuardianUrl(href, getDomain());
      lastObservedTitle = normalizeTitleForCompare(document.title || '');
      clearAIBlockOverlay();
      void checkBlocking();
      evaluateSitePolicies();
      scheduleGuardianEvaluation(0);
      return;
    }

    const nextUrlKey = normalizeGuardianUrl(href, getDomain());
    if (nextUrlKey !== lastEvaluatedUrlKey) {
      if (!hasSpaNavigated && initialPageMetaDesc === null) {
        initialPageMetaDesc = readMetaDescription();
      }
      spaPreNavTitle = normalizeTitleForCompare(document.title || '');
      spaPreNavHeading = readPrimaryHeading();
      hasSpaNavigated = true;
      lastEvaluatedUrlKey = nextUrlKey;
      lastObservedTitle = spaPreNavTitle;
      if (!preserveAIBlockDuringRecheck) {
        isAIBlockedOnPage = false;
        activeAIBlockStreamId = null;
        activeAIBlockReason = '';
        pendingStreamUpdate = null;
      }
      pendingSpaNav = true;
      void checkBlocking();
      evaluateSitePolicies();
      // Wait up to 1400ms for the SPA router to update <title>/DOM (cancelled early by titleObserver or yt-navigate-finish)
      // so AI1 evaluates the new route rather than the previous page's stale title and heading.
      scheduleGuardianEvaluation(1400);
    } else {
      void checkBlocking();
    }
  };

  // 1. Listen for background push notifications (tabs.onUpdated, pre-block warnings, Guardian AI)
  messageListenerRef = (message, _sender, sendResponse) => {
    if (!checkExtensionContextAlive()) return;
    if (!message || !message.type) return;

    if (message.type === 'FG_PING') {
      sendResponse({ ok: true, loadedBundles: getLoadedOverlayBundles() });
      return;
    }

    if (message.type === 'URL_CHANGED') {
      handleObservedUrlTransition(false);
    } else if (message.type === 'PRE_BLOCK_WARNING' && message.domain) {
      if (!isEligibleWebUrl(window.location.href)) return;
      void ensureOverlayLoaded('manualRules', () => Boolean(getOverlaysBridge().showPreBlockWarningToast)).then(
        (ok) => {
          if (ok) {
            getOverlaysBridge().showPreBlockWarningToast?.(message.domain, message.secondsLeft);
          }
        }
      );
    } else if (message.type === 'GUARDIAN_AI1_UNAVAILABLE_NOTICE') {
      if (!isEligibleWebUrl(window.location.href) || document.visibilityState !== 'visible') return;
      void ensureOverlayLoaded('manualRules', () => Boolean(getOverlaysBridge().showAI1UnavailableToast)).then(
        (ok) => {
          if (ok && document.visibilityState === 'visible') {
            getOverlaysBridge().showAI1UnavailableToast?.(message.message);
          }
        }
      );
    } else if (message.type === 'GUARDIAN_SHOW_FOCUS_INVITE') {
      if (!isEligibleWebUrl(window.location.href) || document.visibilityState !== 'visible') return;
      if (
        hasHigherPriorityOverlayMounted() ||
        hasExistingShadowRoot()?.getElementById('focus-ask-everytime-overlay')
      ) {
        return;
      }
      void ensureOverlayLoaded('focusInvite', () => Boolean(getOverlaysBridge().showFocusInviteCard)).then((ok) => {
        if (
          !ok ||
          document.visibilityState !== 'visible' ||
          hasHigherPriorityOverlayMounted() ||
          hasExistingShadowRoot()?.getElementById('focus-ask-everytime-overlay')
        ) {
          return;
        }
        getOverlaysBridge().showFocusInviteCard?.({
          defaultStrictMode: Boolean(message.defaultStrictMode),
        });
      });
    } else if (message.type === 'GUARDIAN_HIDE_FOCUS_INVITE') {
      removeOverlayById('focus-invite-card');
    } else if (message.type === 'GUARDIAN_SHOW_GOAL_PROMPT') {
      if (!isEligibleWebUrl(window.location.href)) return;
      removeOverlayById('focus-invite-card');
      void ensureOverlayLoaded('goalPrompt', () => Boolean(getOverlaysBridge().showGoalPromptOverlay)).then((ok) => {
        if (!ok) return;
        getOverlaysBridge().showGoalPromptOverlay?.({
          reasonText: message.reasonText,
          defaultStrictMode: Boolean(message.defaultStrictMode),
        });
      });
    } else if (message.type === 'GUARDIAN_HIDE_GOAL_PROMPT') {
      removeOverlayById('focus-goal-prompt-overlay');
    } else if (message.type === 'GUARDIAN_SHOW_COMPLETION_CARD' && message.pending) {
      if (!isEligibleWebUrl(window.location.href) || document.visibilityState !== 'visible') return;
      removeOverlayById('focus-invite-card');
      removeOverlayById('focus-goal-prompt-overlay');
      clearAIBlockOverlay();
      void ensureOverlayLoaded('completionCard', () => Boolean(getOverlaysBridge().showCompletionCard)).then((ok) => {
        if (!ok || document.visibilityState !== 'visible') return;
        getOverlaysBridge().showCompletionCard?.({ pending: message.pending });
      });
    } else if (message.type === 'GUARDIAN_HIDE_COMPLETION_CARD') {
      removeOverlayById('focus-completion-card');
    } else if (message.type === 'GUARDIAN_SHOW_CELEBRATION' && message.stats) {
      if (!isEligibleWebUrl(window.location.href)) return;
      hideTransientCards();
      removeOverlayById('focus-goal-prompt-overlay');
      void ensureOverlayLoaded('celebration', () => Boolean(getOverlaysBridge().showCelebrationOverlay)).then((ok) => {
        if (!ok) return;
        getOverlaysBridge().showCelebrationOverlay?.(message.stats, {
          defaultStrictMode: Boolean(message.defaultStrictMode),
        });
      });
    } else if (message.type === 'GUARDIAN_SHOW_BLOCK') {
      if (!isEligibleWebUrl(window.location.href)) return;
      if (message.targetUrl) {
        const currentKey = normalizeGuardianUrl(window.location.href, getDomain());
        const targetKey = normalizeGuardianUrl(message.targetUrl, getDomainFromUrl(message.targetUrl) || '');
        if (currentKey !== targetKey) {
          return;
        }
      }

      hideTransientCards();
      removeOverlayById('focus-goal-prompt-overlay');
      dismissAskEveryTimeForBlock();
      isAIBlockedOnPage = true;
      const blockedDomain = getDomain();
      const blockedUrl = window.location.href;
      const verdict = 2 as const;
      const overlayType = 'ai-block' as const;
      const defaultMsg = 'This page pulls attention away from your current focus goal.';
      const isStreaming = Boolean(message.streaming);
      const streamId = typeof message.streamId === 'string' ? message.streamId : null;
      activeAIBlockStreamId = streamId;
      const resolvedReason = isStreaming ? (message.reason || '') : (message.reason || defaultMsg);
      activeAIBlockReason = resolvedReason;
      pendingStreamUpdate = null;
      const strictMode = Boolean(message.strictMode);

      void ensureOverlayLoaded('blockscreen', () => Boolean(getOverlaysBridge().showBlockscreenOverlay)).then((ok) => {
        if (!ok || !isAIBlockedOnPage) return;
        if (streamId && activeAIBlockStreamId !== streamId) return;
        dismissAskEveryTimeForBlock();
        getOverlaysBridge().showBlockscreenOverlay?.(
          blockedDomain,
          activeAIBlockReason,
          overlayType,
          'Focus Guardian AI',
          [],
          '',
          false,
          undefined,
          {
            goal: message.goal || '',
            strictMode,
            autoTriggered: Boolean(message.autoTriggered),
            isStreaming,
            onAppeal: () => {
              const ctx = extractPageContext();
              chrome.runtime.sendMessage(
                {
                  type: 'OPEN_GUARDIAN_APPEAL',
                  url: ctx.url,
                  domain: ctx.domain,
                  title: ctx.title,
                  snippet: ctx.snippet,
                  verdict,
                  reason: activeAIBlockReason || defaultMsg,
                },
                () => {
                  void chrome.runtime?.lastError;
                }
              );
            },
            onMistake: () => {
              clearAIBlockOverlay();
              chrome.runtime.sendMessage(
                {
                  type: 'GUARDIAN_OVERRIDE_VERDICT',
                  domain: blockedDomain,
                  url: blockedUrl,
                  allow: true,
                  scope: 'url',
                  reason: 'User marked page block as a mistake',
                },
                () => {
                  void chrome.runtime?.lastError;
                }
              );
            },
          }
        );

        if (pendingStreamUpdate && (!streamId || !pendingStreamUpdate.streamId || pendingStreamUpdate.streamId === streamId)) {
          const finalText = pendingStreamUpdate.reason || (pendingStreamUpdate.done ? defaultMsg : '');
          activeAIBlockReason = finalText;
          getOverlaysBridge().updateBlockscreenReason?.(finalText, pendingStreamUpdate.done);
          pendingStreamUpdate = null;
        }
      });
    } else if (message.type === 'GUARDIAN_UPDATE_BLOCK_REASON') {
      if (!isAIBlockedOnPage || !isEligibleWebUrl(window.location.href)) return;
      if (message.targetUrl) {
        const currentKey = normalizeGuardianUrl(window.location.href, getDomain());
        const targetKey = normalizeGuardianUrl(message.targetUrl, getDomainFromUrl(message.targetUrl) || '');
        if (currentKey !== targetKey) {
          return;
        }
      }
      const streamId = typeof message.streamId === 'string' ? message.streamId : null;
      if (streamId && activeAIBlockStreamId && streamId !== activeAIBlockStreamId) {
        return;
      }
      const done = Boolean(message.done);
      const nextReason = typeof message.reason === 'string' ? message.reason : '';
      if (nextReason) {
        activeAIBlockReason = nextReason;
      } else if (done && !activeAIBlockReason) {
        activeAIBlockReason = 'This page pulls attention away from your current focus goal.';
      }

      const overlayMounted = Boolean(hasExistingShadowRoot()?.getElementById('focus-blockscreen-overlay'));
      if (overlayMounted && getOverlaysBridge().updateBlockscreenReason) {
        getOverlaysBridge().updateBlockscreenReason?.(activeAIBlockReason, done);
        pendingStreamUpdate = null;
      } else {
        pendingStreamUpdate = { streamId, reason: activeAIBlockReason, done };
      }
    } else if (message.type === 'GUARDIAN_CLEAR_BLOCK') {
      clearAIBlockOverlay();
    } else if (message.type === 'GUARDIAN_REQUEST_DETAILS') {
      sendResponse(extractPageContext());
      return true;
    } else if (message.type === 'GUARDIAN_REQUEST_CONTEXT') {
      const ctx = message.includeDetails ? extractPageContext() : extractQuickPageContext();
      sendResponse({
        ...ctx,
        isDocumentLoading: document.readyState === 'loading' || pendingSpaNav,
      });
      return true;
    }
  };
  chrome.runtime.onMessage.addListener(messageListenerRef);

  // 2. Event-driven SPA URL & meaningful title change listeners
  const onUrlChange = (preserveAIBlockDuringRecheck: boolean = false) => {
    if (!checkExtensionContextAlive()) return;
    const href = window.location.href;
    const nextUrlKey = normalizeGuardianUrl(href, getDomain());
    if (nextUrlKey !== lastEvaluatedUrlKey) {
      handleObservedUrlTransition(preserveAIBlockDuringRecheck);
    }
  };

  window.addEventListener('popstate', () => onUrlChange(false), { signal });
  window.addEventListener('hashchange', () => onUrlChange(false), { signal });

  const attachTitleObserver = () => {
    if (isContextInvalidated) return;
    const titleEl = document.querySelector('title');
    if (!titleEl) return;
    titleObserver = new MutationObserver(() => {
      if (!checkExtensionContextAlive()) return;
      const nextTitle = normalizeTitleForCompare(document.title || '');
      if (nextTitle && nextTitle !== lastObservedTitle) {
        lastObservedTitle = nextTitle;
        if (pendingSpaNav) {
          if (isTransientSpaTitle(nextTitle, window.location.href)) {
            return;
          }
          pendingSpaNav = false;
          scheduleGuardianEvaluation(150);
        } else {
          scheduleGuardianEvaluation(350);
        }
      }
    });
    titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachTitleObserver, { once: true, signal });
  } else {
    attachTitleObserver();
  }

  document.addEventListener(
    'yt-navigate-finish',
    () => {
      if (!checkExtensionContextAlive()) return;
      if (!isEligibleWebUrl(window.location.href)) return;
      lastObservedTitle = normalizeTitleForCompare(document.title || '');
      if (pendingSpaNav) {
        pendingSpaNav = false;
        scheduleGuardianEvaluation(120);
      }
    },
    { signal }
  );

  // Hook History API pushState and replaceState for instant zero-overhead SPA detection
  try {
    const originalPushState = history.pushState;
    history.pushState = function (...args) {
      originalPushState.apply(this, args);
      if (!isContextInvalidated) {
        onUrlChange(false);
      }
    };

    const originalReplaceState = history.replaceState;
    history.replaceState = function (...args) {
      originalReplaceState.apply(this, args);
      if (!isContextInvalidated) {
        onUrlChange(true);
      }
    };
  } catch {
    // Fallback if History API is sealed
  }

  // 3. Storage update listener
  storageListenerRef = (changes) => {
    if (!checkExtensionContextAlive()) return;
    if (changes.guardianSession) {
      const nextSession = changes.guardianSession.newValue as any;
      const isOnBreak = Boolean(nextSession?.breakUntil && nextSession.breakUntil > Date.now());
      if (!nextSession?.isActive || isOnBreak) {
        clearAIBlockOverlay();
      }
      if (nextSession?.isActive && !isOnBreak) {
        removeOverlayById('focus-ask-everytime-overlay');
      }
      if (isOnBreak || nextSession?.isActive) {
        hideTransientCards();
        removeOverlayById('focus-goal-prompt-overlay');
      }
    }
    if (changes.focusSession) {
      const nextFocus = changes.focusSession.newValue as any;
      if (nextFocus?.isActive) {
        hideTransientCards();
        removeOverlayById('focus-goal-prompt-overlay');
        if (nextFocus.isBreak) {
          clearAIBlockOverlay();
        } else {
          removeOverlayById('focus-ask-everytime-overlay');
        }
      }
    }
    if (changes.guardianCompletedPending && !changes.guardianCompletedPending.newValue) {
      removeOverlayById('focus-completion-card');
    }
    if (changes.guardianVerdicts) {
      const nextVerdicts = changes.guardianVerdicts.newValue as Record<string, Record<string, any>> | undefined;
      if (nextVerdicts && typeof nextVerdicts === 'object') {
        const currentDomain = getDomain();
        const currentUrlKey = normalizeGuardianUrl(window.location.href, currentDomain);
        const now = Date.now();
        const hasAllowOverride = Object.values(nextVerdicts).some(
          (sessionMap) =>
            sessionMap &&
            typeof sessionMap === 'object' &&
            Object.values(sessionMap).some((rec: any) => {
              if (!rec || rec.source !== 'override' || rec.verdict !== 0) return false;
              if (rec.expiresAt && rec.expiresAt <= now) return false;
              const isDomainScoped =
                typeof rec.urlKey === 'string' && rec.urlKey.startsWith('domain::');
              if (isDomainScoped) {
                return Boolean(rec.domain && isDomainMatch(rec.domain, currentDomain));
              }
              return rec.urlKey === currentUrlKey;
            })
        );
        if (hasAllowOverride) {
          clearAIBlockOverlay();
        }
      }
    }
    if (
      changes.settings ||
      changes.blockedByOverlay ||
      changes.blockedByGentleNudge ||
      changes.rules ||
      changes.isFocusModeActive ||
      changes.isBlockAllExceptEnabled ||
      changes.focusAllowedSites ||
      changes.temporaryUnblocks ||
      changes.sessionStarts ||
      changes.focusSession ||
      changes.guardianSession
    ) {
      void checkBlocking();
      evaluateSitePolicies();
    }
  };
  chrome.storage.onChanged.addListener(storageListenerRef);
}

initContentScript();
