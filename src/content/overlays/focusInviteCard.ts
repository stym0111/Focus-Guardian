import {
  checkAndHideHost,
  getShadowRoot,
  hasExistingShadowRoot,
  openGoalPromptLazily,
} from '../bridge';
import { CLOSE_CROSS_SVG, bindOverlayImageFallbacks, renderBrandLogo } from './brandLogo';

export interface FocusInviteOptions {
  defaultStrictMode?: boolean;
  onDismiss?: () => void;
  onAccept?: () => void;
}

/**
 * Non-intrusive top-right card shown when Chrome opens (without dimming or blocking the page)
 * asking whether the user wants to start a focus session.
 */
export function showFocusInviteCard(options: FocusInviteOptions = {}) {
  const root = getShadowRoot();

  // Never show invite card if a full blocking/goal/celebration overlay or completion card is visible
  if (
    root.getElementById('focus-invite-card') ||
    root.getElementById('focus-goal-prompt-overlay') ||
    root.getElementById('focus-blockscreen-overlay') ||
    root.getElementById('focus-ask-everytime-overlay') ||
    root.getElementById('focus-completion-card') ||
    root.getElementById('focus-celebration-overlay')
  ) {
    checkAndHideHost();
    return;
  }

  const card = document.createElement('div');
  card.id = 'focus-invite-card';
  card.className = 'fg-floating-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Focus Guardian session prompt');

  card.innerHTML = `
    <div class="fg-card-header">
      <div class="fg-brand">
        ${renderBrandLogo(28)}
        <span class="fg-brand-name">Focus Guardian</span>
      </div>
      <button id="fg-invite-close" type="button" class="fg-close-btn" aria-label="Close" title="Dismiss for this browser session">
        ${CLOSE_CROSS_SVG}
      </button>
    </div>

    <h3 class="fg-card-title">Ready to focus?</h3>
    <p class="fg-card-desc">
      Set a clear goal and let Guardian AI quietly keep distractions away.
    </p>

    <div class="fg-card-actions">
      <button id="fg-invite-not-now" type="button" class="fg-btn-sm fg-btn-muted">
        Not now
      </button>
      <button id="fg-invite-start" type="button" class="fg-btn-sm fg-btn-emerald">
        Start Focus
      </button>
    </div>
  `;

  bindOverlayImageFallbacks(card);
  root.appendChild(card);
  checkAndHideHost();

  const dismiss = () => {
    card.remove();
    checkAndHideHost();
    if (options.onDismiss) {
      options.onDismiss();
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'GUARDIAN_DISMISS_PROMPT' }, () => {
        void chrome.runtime?.lastError;
      });
    }
  };

  const accept = () => {
    card.remove();
    checkAndHideHost();
    if (options.onAccept) {
      options.onAccept();
    } else {
      openGoalPromptLazily(Boolean(options.defaultStrictMode));
    }
  };

  card.querySelector('#fg-invite-close')?.addEventListener('click', dismiss);
  card.querySelector('#fg-invite-not-now')?.addEventListener('click', dismiss);
  card.querySelector('#fg-invite-start')?.addEventListener('click', accept);
}

export function hideFocusInviteCard() {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const existing = root.getElementById('focus-invite-card');
  if (existing) {
    existing.remove();
    checkAndHideHost();
  }
}
