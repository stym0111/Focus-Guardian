import { injectFocusStyles } from './styles';
import { getContentRuntimeHooks } from './bridge';

let shadowHost: HTMLElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let originalOverflow = '';
let originalDocOverflow = '';
let isScrollLocked = false;
let guardsInitialized = false;
let guardsAbortController: AbortController | null = null;
let persistenceObserverStarted = false;
let persistenceObserver: MutationObserver | null = null;
let persistenceCheckTimer: ReturnType<typeof setTimeout> | null = null;
let primaryOverlayInput: HTMLElement | null = null;
let lastFocusedOverlayEl: HTMLElement | null = null;
let focusRestorePending = false;
const overlayKeydownHandlers = new Map<string, (e: KeyboardEvent) => void>();

function startPersistenceObserver() {
  if (persistenceObserverStarted || typeof document === 'undefined' || !document.documentElement) return;
  persistenceObserverStarted = true;

  persistenceObserver = new MutationObserver(() => {
    if (typeof chrome !== 'undefined' && !chrome.runtime?.id) {
      getContentRuntimeHooks().teardown?.();
      return;
    }
    if (shadowRoot && shadowHost && !document.documentElement.contains(shadowHost)) {
      if (persistenceCheckTimer) clearTimeout(persistenceCheckTimer);
      persistenceCheckTimer = setTimeout(() => {
        if (typeof chrome !== 'undefined' && !chrome.runtime?.id) {
          getContentRuntimeHooks().teardown?.();
          return;
        }
        if (shadowRoot && shadowHost && !document.documentElement.contains(shadowHost)) {
          document.documentElement.appendChild(shadowHost);
          checkAndHideHost();
        }
        getContentRuntimeHooks().recheckBlocking?.();
      }, 300);
    }
  });

  persistenceObserver.observe(document.documentElement, {
    childList: true,
    subtree: false,
  });
}

const FULL_OVERLAY_IDS = [
  'focus-blockscreen-overlay',
  'focus-challenge-gate',
  'focus-session-timer',
  'focus-interrupt-overlay',
  'focus-goal-prompt-overlay',
  'focus-celebration-overlay',
  'focus-ask-everytime-overlay',
];

function isFullOverlayActive(): boolean {
  if (!shadowRoot) return false;
  return FULL_OVERLAY_IDS.some((id) => Boolean(shadowRoot!.getElementById(id)));
}

function isEventFromShadowHost(e: Event): boolean {
  if (!shadowHost) return false;
  if (e.target === shadowHost) return true;
  if (typeof e.composedPath === 'function') {
    return e.composedPath().includes(shadowHost);
  }
  return false;
}

export function setPrimaryOverlayInput(el: HTMLElement | null) {
  primaryOverlayInput = el;
  if (el) {
    lastFocusedOverlayEl = el;
  }
}

export function registerShadowKeydownHandler(
  overlayId: string,
  handler: (e: KeyboardEvent) => void
): () => void {
  overlayKeydownHandlers.set(overlayId, handler);
  return () => {
    overlayKeydownHandlers.delete(overlayId);
  };
}

export function restoreOverlayFocus() {
  if (!shadowRoot || !shadowHost || !isFullOverlayActive()) return;
  if (typeof document !== 'undefined' && !document.hasFocus()) return;

  const target =
    (lastFocusedOverlayEl && lastFocusedOverlayEl.isConnected && lastFocusedOverlayEl) ||
    (primaryOverlayInput && primaryOverlayInput.isConnected && primaryOverlayInput) ||
    null;
  if (!target) return;

  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
}

function scheduleOverlayFocusRestore() {
  if (focusRestorePending) return;
  focusRestorePending = true;
  const run = () => {
    focusRestorePending = false;
    if (!isFullOverlayActive() || !shadowHost || typeof document === 'undefined') return;
    if (!document.hasFocus()) return;
    if (document.activeElement !== shadowHost) {
      restoreOverlayFocus();
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(run);
  } else {
    setTimeout(run, 0);
  }
}

/**
 * Installs early capture-phase keyboard and focus isolation on `window`/`document`
 * so host-page global shortcuts and focus traps cannot hijack typing inside Shadow DOM overlays.
 * Safe to call repeatedly; registers once at `document_start`.
 */
export function initShadowHostGuards() {
  if (guardsInitialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  guardsInitialized = true;
  guardsAbortController = new AbortController();
  const { signal } = guardsAbortController;

  // Capture-phase keyboard shield on window prevents host-page window/document shortcuts
  // (which see e.target retargeted to <focus-guard-host> instead of <textarea>) from stealing keys.
  const kbdEvents = ['keydown', 'keypress', 'keyup'] as const;
  for (const evt of kbdEvents) {
    window.addEventListener(
      evt,
      (e) => {
        if (!isFullOverlayActive() || !isEventFromShadowHost(e)) return;
        e.stopImmediatePropagation();

        if (evt === 'keydown' && shadowRoot) {
          for (const [overlayId, handler] of overlayKeydownHandlers.entries()) {
            if (shadowRoot.getElementById(overlayId)) {
              handler(e as KeyboardEvent);
            }
          }
        }
      },
      { capture: true, signal }
    );
  }

  // Reclaim focus immediately if host-page hydration/modals steal focus while an overlay is open.
  document.addEventListener(
    'focusin',
    (e) => {
      if (!isFullOverlayActive() || !shadowHost || !document.hasFocus()) return;
      const target = e.target as Node | null;
      if (target && target !== shadowHost && !shadowHost.contains(target)) {
        e.stopImmediatePropagation();
        restoreOverlayFocus();
        scheduleOverlayFocusRestore();
      }
    },
    { capture: true, signal }
  );
}

function attachShadowBoundaryListeners(host: HTMLElement, root: ShadowRoot) {
  // Bubble-phase isolation on shadowRoot lets inputs process native typing/events cleanly,
  // then stops events from bubbling out into host-page document/window listeners.
  const bubbleShieldEvents = [
    'keydown',
    'keypress',
    'keyup',
    'beforeinput',
    'input',
    'compositionstart',
    'compositionupdate',
    'compositionend',
    'mousedown',
    'mouseup',
    'pointerdown',
    'pointerup',
    'click',
    'wheel',
  ] as const;

  for (const evt of bubbleShieldEvents) {
    root.addEventListener(
      evt,
      (e) => {
        if (evt === 'pointerdown' || evt === 'keydown') {
          if (getContentRuntimeHooks().checkContextAlive && !getContentRuntimeHooks().checkContextAlive!()) {
            return;
          }
        }
        if (isFullOverlayActive()) {
          e.stopPropagation();
        }
      },
      false
    );
  }

  root.addEventListener(
    'focusin',
    (e) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        lastFocusedOverlayEl = target;
      }
    },
    true
  );

  host.addEventListener('focusout', () => {
    if (isFullOverlayActive()) {
      scheduleOverlayFocusRestore();
    }
  });
}

export function getShadowRoot(): ShadowRoot {
  initShadowHostGuards();
  startPersistenceObserver();

  if (!shadowHost || !shadowRoot) {
    shadowHost = document.createElement('focus-guard-host');
    shadowHost.style.setProperty('position', 'fixed', 'important');
    shadowHost.style.setProperty('inset', '0', 'important');
    shadowHost.style.setProperty('z-index', '2147483647', 'important');
    shadowHost.style.setProperty('display', 'none', 'important'); 
    shadowHost.style.setProperty('pointer-events', 'none', 'important');
    
    document.documentElement.appendChild(shadowHost);
    shadowRoot = shadowHost.attachShadow({ mode: 'closed' });
    attachShadowBoundaryListeners(shadowHost, shadowRoot);
    injectFocusStyles(shadowRoot);
  } else if (!document.documentElement.contains(shadowHost)) {
    document.documentElement.appendChild(shadowHost);
  }
  
  shadowHost.style.setProperty('display', 'block', 'important');
  shadowHost.style.setProperty('pointer-events', 'auto', 'important');
  getContentRuntimeHooks().onUiStateChange?.(true);
  return shadowRoot;
}

export function hasExistingShadowRoot(): ShadowRoot | null {
  return shadowRoot;
}

export function hasVisibleUiMounted(): boolean {
  if (!shadowRoot) return false;
  if (isFullOverlayActive()) return true;
  return Boolean(
    shadowRoot.getElementById('focus-wrapup-banner') ||
      shadowRoot.getElementById('focus-preblock-toast') ||
      shadowRoot.getElementById('focus-ai1-unavailable-toast') ||
      shadowRoot.getElementById('focus-invite-card') ||
      shadowRoot.getElementById('focus-completion-card')
  );
}

export function setHostPointerEvents(mode: 'auto' | 'none') {
  if (shadowHost) {
    shadowHost.style.setProperty('pointer-events', mode, 'important');
  }
}

export function checkAndHideHost() {
  if (shadowRoot && shadowHost) {
    const hasFullOverlay = isFullOverlayActive();

    const hasFloatingElement = Boolean(
      shadowRoot.getElementById('focus-wrapup-banner') ||
      shadowRoot.getElementById('focus-preblock-toast') ||
      shadowRoot.getElementById('focus-ai1-unavailable-toast') ||
      shadowRoot.getElementById('focus-invite-card') ||
      shadowRoot.getElementById('focus-completion-card')
    );

    if (hasFullOverlay) {
      shadowHost.style.setProperty('display', 'block', 'important');
      shadowHost.style.setProperty('pointer-events', 'auto', 'important');
      if (typeof document !== 'undefined' && document.hasFocus() && document.activeElement !== shadowHost) {
        scheduleOverlayFocusRestore();
      }
    } else if (hasFloatingElement) {
      shadowHost.style.setProperty('display', 'block', 'important');
      shadowHost.style.setProperty('pointer-events', 'none', 'important');
      unlockScroll();
    } else {
      shadowHost.style.setProperty('display', 'none', 'important');
      shadowHost.style.setProperty('pointer-events', 'none', 'important');
      primaryOverlayInput = null;
      lastFocusedOverlayEl = null;
      unlockScroll();
    }
  }
}

export function lockScroll() {
  if (isScrollLocked) return;
  if (document.body) {
    originalOverflow = document.body.style.overflow;
    document.body.style.setProperty('overflow', 'hidden', 'important');
    isScrollLocked = true;
  } else if (document.documentElement) {
    originalDocOverflow = document.documentElement.style.overflow;
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');
    isScrollLocked = true;
  }
}

export function unlockScroll() {
  if (!isScrollLocked) return;
  if (document.body) {
    document.body.style.overflow = originalOverflow;
  }
  if (document.documentElement) {
    document.documentElement.style.overflow = originalDocOverflow;
  }
  isScrollLocked = false;
}

export function getShadowHostElement(): HTMLElement | null {
  return shadowHost;
}

export function resetShadowHost() {
  shadowHost = null;
  shadowRoot = null;
  primaryOverlayInput = null;
  lastFocusedOverlayEl = null;
  overlayKeydownHandlers.clear();
}

export function destroyShadowHost() {
  if (persistenceCheckTimer) {
    clearTimeout(persistenceCheckTimer);
    persistenceCheckTimer = null;
  }
  if (persistenceObserver) {
    persistenceObserver.disconnect();
    persistenceObserver = null;
  }
  persistenceObserverStarted = false;

  if (guardsAbortController) {
    guardsAbortController.abort();
    guardsAbortController = null;
  }
  guardsInitialized = false;

  unlockScroll();
  if (shadowHost) {
    shadowHost.remove();
  }
  resetShadowHost();
}
