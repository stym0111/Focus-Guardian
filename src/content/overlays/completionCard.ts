import { checkAndHideHost, getShadowRoot, hasExistingShadowRoot } from '../shadowHost';
import type { GuardianCompletedPending } from '../../types';
import { CLOSE_CROSS_SVG, escapeHtml, renderBrandLogo } from './brandLogo';

export interface CompletionCardOptions {
  pending: GuardianCompletedPending;
  onExtend?: (minutes: number) => void;
  onFinish?: () => void;
  onClose?: () => void;
}

/**
 * Non-intrusive card injected in the active tab when a focus session finishes,
 * letting the user either extend the session or finish & celebrate.
 */
export function showCompletionCard(options: CompletionCardOptions) {
  const root = getShadowRoot();
  const existing = root.getElementById('focus-completion-card');
  if (existing) {
    existing.remove();
  }

  const { pending } = options;
  let selectedExtendMinutes = 5;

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
    <p class="fg-card-desc" style="margin-bottom: 12px;">
      Completed <strong style="color:#6ee7b7;">${escapeHtml(pending.goal || 'Focus Session')}</strong> (${pending.durationMinutes} min). Extend a little longer or finish up?
    </p>

    <div id="fg-extend-chips" style="display:flex;gap:6px;margin-bottom:12px;">
      <button type="button" data-mins="5" class="fg-extend-chip selected" style="flex:1;">+5 min</button>
      <button type="button" data-mins="10" class="fg-extend-chip" style="flex:1;">+10 min</button>
      <button type="button" data-mins="15" class="fg-extend-chip" style="flex:1;">+15 min</button>
    </div>

    <div class="fg-card-actions">
      <button id="fg-completion-extend" type="button" class="fg-btn-sm fg-btn-muted">
        Extend +5m
      </button>
      <button id="fg-completion-finish" type="button" class="fg-btn-sm fg-btn-emerald">
        Finish
      </button>
    </div>
  `;

  root.appendChild(card);
  checkAndHideHost();

  const extendBtn = card.querySelector('#fg-completion-extend') as HTMLButtonElement;
  const finishBtn = card.querySelector('#fg-completion-finish') as HTMLButtonElement;
  const closeBtn = card.querySelector('#fg-completion-close') as HTMLButtonElement;
  const chips = Array.from(card.querySelectorAll('#fg-extend-chips button')) as HTMLButtonElement[];

  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      chips.forEach((c) => c.classList.remove('selected'));
      chip.classList.add('selected');
      selectedExtendMinutes = parseInt(chip.getAttribute('data-mins') || '5', 10) || 5;
      if (extendBtn) {
        extendBtn.textContent = `Extend +${selectedExtendMinutes}m`;
      }
    });
  });

  extendBtn?.addEventListener('click', () => {
    extendBtn.disabled = true;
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
    extendBtn.disabled = true;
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
