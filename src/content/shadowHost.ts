import { injectFocusStyles } from './styles';

let shadowHost: HTMLElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let originalOverflow = '';
let isScrollLocked = false;

export function getShadowRoot(): ShadowRoot {
  if (!shadowHost || !shadowRoot) {
    shadowHost = document.createElement('focus-guard-host');
    shadowHost.style.setProperty('position', 'fixed', 'important');
    shadowHost.style.setProperty('inset', '0', 'important');
    shadowHost.style.setProperty('z-index', '2147483647', 'important');
    shadowHost.style.setProperty('display', 'none', 'important'); 
    shadowHost.style.setProperty('pointer-events', 'none', 'important');
    
    document.documentElement.appendChild(shadowHost);
    shadowRoot = shadowHost.attachShadow({ mode: 'closed' });
    injectFocusStyles(shadowRoot);
  } else if (!document.documentElement.contains(shadowHost)) {
    document.documentElement.appendChild(shadowHost);
  }
  
  shadowHost.style.setProperty('display', 'block', 'important');
  shadowHost.style.setProperty('pointer-events', 'auto', 'important');
  return shadowRoot;
}

export function hasExistingShadowRoot(): ShadowRoot | null {
  return shadowRoot;
}

export function setHostPointerEvents(mode: 'auto' | 'none') {
  if (shadowHost) {
    shadowHost.style.setProperty('pointer-events', mode, 'important');
  }
}

export function checkAndHideHost() {
  if (shadowRoot && shadowHost) {
    const hasFullOverlay = Boolean(
      shadowRoot.getElementById('focus-blockscreen-overlay') || 
      shadowRoot.getElementById('focus-challenge-gate') || 
      shadowRoot.getElementById('focus-session-timer') || 
      shadowRoot.getElementById('focus-interrupt-overlay') ||
      shadowRoot.getElementById('focus-goal-prompt-overlay')
    );

    const hasFloatingElement = Boolean(
      shadowRoot.getElementById('focus-wrapup-banner') ||
      shadowRoot.getElementById('focus-preblock-toast')
    );

    if (hasFullOverlay) {
      shadowHost.style.setProperty('display', 'block', 'important');
      shadowHost.style.setProperty('pointer-events', 'auto', 'important');
    } else if (hasFloatingElement) {
      shadowHost.style.setProperty('display', 'block', 'important');
      shadowHost.style.setProperty('pointer-events', 'none', 'important');
      unlockScroll();
    } else {
      shadowHost.style.setProperty('display', 'none', 'important');
      shadowHost.style.setProperty('pointer-events', 'none', 'important');
      unlockScroll();
    }
  }
}

export function lockScroll() {
  if (!isScrollLocked && document.body) {
    originalOverflow = document.body.style.overflow;
    document.body.style.setProperty('overflow', 'hidden', 'important');
    isScrollLocked = true;
  }
}

export function unlockScroll() {
  if (isScrollLocked && document.body) {
    document.body.style.overflow = originalOverflow;
    isScrollLocked = false;
  }
}

export function getShadowHostElement(): HTMLElement | null {
  return shadowHost;
}

export function resetShadowHost() {
  shadowHost = null;
  shadowRoot = null;
}
