import { checkAndHideHost, getShadowRoot, hasExistingShadowRoot } from '../bridge';
import type { GuardianCompletedPending } from '../../types';
import { CLOSE_CROSS_SVG, bindOverlayImageFallbacks, escapeHtml, renderBrandLogo } from './brandLogo';

export interface CompletionCardOptions {
  pending: GuardianCompletedPending;
  onExtend?: (minutes: number) => void;
  onFinish?: () => void;
  onClose?: () => void;
}

const DEFAULT_EXTEND_MINUTES = 10;
const MIN_EXTEND_MINUTES = 1;
const MAX_EXTEND_MINUTES = 180;
const DECREASE_STEP_MINUTES = 3;
const INCREASE_STEP_MINUTES = 5;

const BACK_ARROW_SVG = `
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19 12H5"></path>
    <path d="M12 19l-7-7 7-7"></path>
  </svg>
`;

const RESET_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path>
    <path d="M3 3v5h5"></path>
  </svg>
`;

/**
 * Non-intrusive card injected in the active tab when a focus session finishes,
 * letting the user either extend the session (with stepper controls) or finish & celebrate.
 */
export function showCompletionCard(options: CompletionCardOptions) {
  const root = getShadowRoot();
  const existing = root.getElementById('focus-completion-card');
  if (existing) {
    existing.remove();
  }

  const { pending } = options;
  let selectedExtendMinutes = DEFAULT_EXTEND_MINUTES;

  const card = document.createElement('div');
  card.id = 'focus-completion-card';
  card.className = 'fg-floating-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Focus session completed');

  card.innerHTML = `
    <div class="fg-card-header">
      <div class="fg-brand">
        ${renderBrandLogo(28)}
        <span class="fg-brand-name">Session Complete</span>
      </div>
      <button id="fg-completion-close" type="button" class="fg-close-btn" aria-label="Close">
        ${CLOSE_CROSS_SVG}
      </button>
    </div>

    <h3 class="fg-card-title">Focus session finished!</h3>
    <p class="fg-card-desc" style="margin-bottom: 14px;">
      Completed <strong style="color:#6ee7b7;">${escapeHtml(pending.goal || 'Focus Session')}</strong> (${pending.durationMinutes} min). Extend a little longer or finish up?
    </p>

    <div id="fg-completion-initial-actions" class="fg-card-actions">
      <button id="fg-completion-extend-toggle" type="button" class="fg-btn-sm fg-btn-muted">
        Extend
      </button>
      <button id="fg-completion-finish" type="button" class="fg-btn-sm fg-btn-emerald">
        Finish
      </button>
    </div>

    <div id="fg-completion-extend-view" style="display: none;">
      <div class="fg-stepper-row">
        <button id="fg-extend-back" type="button" class="fg-stepper-btn" aria-label="Back" title="Back">
          ${BACK_ARROW_SVG}
        </button>
        <button id="fg-extend-minus" type="button" class="fg-stepper-btn" aria-label="Decrease duration" title="Decrease by 3m">
          −
        </button>
        <div id="fg-extend-value" class="fg-stepper-value">${DEFAULT_EXTEND_MINUTES}m</div>
        <button id="fg-extend-plus" type="button" class="fg-stepper-btn" aria-label="Increase duration" title="Increase by 5m">
          +
        </button>
        <button id="fg-extend-reset" type="button" class="fg-stepper-btn" aria-label="Reset to 10 minutes" title="Reset to 10m">
          ${RESET_ICON_SVG}
        </button>
      </div>
      <div class="fg-card-actions">
        <button id="fg-completion-confirm-extend" type="button" class="fg-btn-sm fg-btn-emerald">
          Extend +${DEFAULT_EXTEND_MINUTES}m
        </button>
      </div>
    </div>
  `;

  bindOverlayImageFallbacks(card);
  root.appendChild(card);
  checkAndHideHost();

  const initialActionsEl = card.querySelector('#fg-completion-initial-actions') as HTMLElement;
  const extendViewEl = card.querySelector('#fg-completion-extend-view') as HTMLElement;
  const extendToggleBtn = card.querySelector('#fg-completion-extend-toggle') as HTMLButtonElement;
  const finishBtn = card.querySelector('#fg-completion-finish') as HTMLButtonElement;
  const closeBtn = card.querySelector('#fg-completion-close') as HTMLButtonElement;

  const backBtn = card.querySelector('#fg-extend-back') as HTMLButtonElement;
  const minusBtn = card.querySelector('#fg-extend-minus') as HTMLButtonElement;
  const plusBtn = card.querySelector('#fg-extend-plus') as HTMLButtonElement;
  const resetBtn = card.querySelector('#fg-extend-reset') as HTMLButtonElement;
  const valueEl = card.querySelector('#fg-extend-value') as HTMLElement;
  const confirmExtendBtn = card.querySelector('#fg-completion-confirm-extend') as HTMLButtonElement;

  const syncStepperDisplay = () => {
    if (valueEl) valueEl.textContent = `${selectedExtendMinutes}m`;
    if (confirmExtendBtn) confirmExtendBtn.textContent = `Extend +${selectedExtendMinutes}m`;
    if (minusBtn) minusBtn.disabled = selectedExtendMinutes <= MIN_EXTEND_MINUTES;
    if (plusBtn) plusBtn.disabled = selectedExtendMinutes >= MAX_EXTEND_MINUTES;
    if (resetBtn) resetBtn.disabled = selectedExtendMinutes === DEFAULT_EXTEND_MINUTES;
  };

  syncStepperDisplay();

  extendToggleBtn?.addEventListener('click', () => {
    initialActionsEl.style.display = 'none';
    extendViewEl.style.display = 'block';
    syncStepperDisplay();
  });

  backBtn?.addEventListener('click', () => {
    extendViewEl.style.display = 'none';
    initialActionsEl.style.display = 'flex';
  });

  minusBtn?.addEventListener('click', () => {
    selectedExtendMinutes = Math.max(MIN_EXTEND_MINUTES, selectedExtendMinutes - DECREASE_STEP_MINUTES);
    syncStepperDisplay();
  });

  plusBtn?.addEventListener('click', () => {
    selectedExtendMinutes = Math.min(MAX_EXTEND_MINUTES, selectedExtendMinutes + INCREASE_STEP_MINUTES);
    syncStepperDisplay();
  });

  resetBtn?.addEventListener('click', () => {
    selectedExtendMinutes = DEFAULT_EXTEND_MINUTES;
    syncStepperDisplay();
  });

  confirmExtendBtn?.addEventListener('click', () => {
    confirmExtendBtn.disabled = true;
    finishBtn.disabled = true;
    card.remove();
    checkAndHideHost();
    if (options.onExtend) {
      options.onExtend(selectedExtendMinutes);
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(
        { type: 'EXTEND_GUARDIAN_SESSION', minutes: selectedExtendMinutes },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    }
  });

  finishBtn?.addEventListener('click', () => {
    extendToggleBtn.disabled = true;
    finishBtn.disabled = true;
    card.remove();
    checkAndHideHost();
    if (options.onFinish) {
      options.onFinish();
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'FINISH_GUARDIAN_SESSION' }, () => {
        void chrome.runtime?.lastError;
      });
    }
  });

  closeBtn?.addEventListener('click', () => {
    card.remove();
    checkAndHideHost();
    if (options.onClose) {
      options.onClose();
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'DISMISS_GUARDIAN_COMPLETION' }, () => {
        void chrome.runtime?.lastError;
      });
    }
  });
}

export function hideCompletionCard() {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const existing = root.getElementById('focus-completion-card');
  if (existing) {
    existing.remove();
    checkAndHideHost();
  }
}
