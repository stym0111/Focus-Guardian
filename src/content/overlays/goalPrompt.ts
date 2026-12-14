import {
  getShadowRoot,
  hasExistingShadowRoot,
  checkAndHideHost,
  lockScroll,
  setPrimaryOverlayInput,
  registerShadowKeydownHandler,
} from '../bridge';
import type { GoalValidationResult } from '../../types';
import { CLOSE_CROSS_SVG, bindOverlayImageFallbacks, renderBrandLogo } from './brandLogo';

export interface GoalPromptOptions {
  reasonText?: string;
  defaultStrictMode?: boolean;
  onDismiss?: () => void;
  onSubmitted?: (goal: string, durationMinutes: number, strictMode: boolean) => void;
}

function validateGoalWithBackground(goal: string): Promise<GoalValidationResult> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.resolve({ valid: true, fallbackAllowed: true });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ valid: true, fallbackAllowed: true });
      }
    }, 2200);

    try {
      chrome.runtime.sendMessage(
        { type: 'VALIDATE_GUARDIAN_GOAL', goal },
        (res?: GoalValidationResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime?.lastError || !res || typeof res.valid !== 'boolean') {
            resolve({ valid: true, fallbackAllowed: true });
          } else {
            resolve(res);
          }
        }
      );
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ valid: true, fallbackAllowed: true });
      }
    }
  });
}

/**
 * Full-screen Shadow DOM commitment prompt displayed when the user chooses to focus.
 * Includes a top-right close cross button and AI-assisted goal validation.
 */
export function showGoalPromptOverlay(options: GoalPromptOptions = {}) {
  const root = getShadowRoot();
  if (root.getElementById('focus-goal-prompt-overlay')) return;

  // Remove any invite card or stale block overlay so the goal prompt is clean
  root.getElementById('focus-invite-card')?.remove();
  root.getElementById('focus-blockscreen-overlay')?.remove();

  lockScroll();

  const overlay = document.createElement('div');
  overlay.id = 'focus-goal-prompt-overlay';
  overlay.className = 'overlay';

  let selectedMinutes = 45;
  let isCustom = false;
  let isSubmitting = false;

  overlay.innerHTML = `
    <button
      id="btn-close-goal-prompt"
      type="button"
      class="fg-overlay-close-btn"
      aria-label="Close"
      title="Close"
    >
      ${CLOSE_CROSS_SVG}
    </button>

    <div class="content-container" style="max-width: 560px; text-align: left; align-items: stretch;">
      <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 20px;">
        ${renderBrandLogo(36)}
        <span style="font-size: 13px; font-weight: 600; letter-spacing: 0.04em; color: rgba(255,255,255,0.7);">Focus Guardian</span>
      </div>

      <h1 class="title" style="font-size: clamp(28px, 4vw, 38px); margin-bottom: 10px; text-align: left;">
        What are you focusing on?
      </h1>
      <p class="subtitle" style="font-size: 16px; margin-bottom: 24px; max-width: none; text-align: left;">
        ${options.reasonText || 'Define one clear task. Be specific about what you want to accomplish.'}
      </p>

      <textarea
        id="guardian-goal-input"
        class="input-field"
        placeholder="e.g. Complete 3 pages of my research paper"
        style="height: 112px; padding: 18px 20px; font-size: 16px; margin-bottom: 22px;"
      ></textarea>

      <div style="margin-bottom: 22px;">
        <div style="font-size: 13px; font-weight: 600; color: rgba(255,255,255,0.75); margin-bottom: 10px;">
          How long will you focus?
        </div>
        <div id="guardian-duration-row" style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px;">
          <button type="button" data-mins="25" class="time-chip" style="padding: 12px 10px; font-size: 14px; border-radius: 12px;">25 min</button>
          <button type="button" data-mins="45" class="time-chip selected" style="padding: 12px 10px; font-size: 14px; border-radius: 12px; background: #10b981; border-color: #10b981; color: #052e16; font-weight: 700;">45 min</button>
          <button type="button" data-mins="60" class="time-chip" style="padding: 12px 10px; font-size: 14px; border-radius: 12px;">60 min</button>
          <button type="button" data-mins="custom" class="time-chip" style="padding: 12px 10px; font-size: 14px; border-radius: 12px;">Custom</button>
        </div>
        <div id="guardian-custom-wrap" style="display: none; margin-top: 10px; align-items: center; gap: 10px;">
          <input
            id="guardian-custom-minutes"
            type="number"
            min="1"
            max="240"
            value="30"
            class="input-field"
            style="width: 120px; padding: 10px 14px; font-size: 15px; margin-bottom: 0;"
          />
          <span style="font-size: 14px; color: rgba(255,255,255,0.65);">minutes (1–240)</span>
        </div>
      </div>

      <label style="display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; border-radius: 14px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); margin-bottom: 22px; cursor: pointer;">
        <input
          id="guardian-strict-checkbox"
          type="checkbox"
          ${options.defaultStrictMode ? 'checked' : ''}
          style="width: 18px; height: 18px; margin-top: 2px; accent-color: #10b981; cursor: pointer; flex-shrink: 0;"
        />
        <span style="display: flex; flex-direction: column; gap: 2px;">
          <span style="font-size: 14px; font-weight: 600; color: #ffffff;">Strict Mode</span>
          <span style="font-size: 13px; color: rgba(255,255,255,0.6); line-height: 1.45;">
            Stay focused until the timer ends. Distractions require appealing to Guardian AI.
          </span>
        </span>
      </label>

      <div id="guardian-goal-error" style="display: none; color: #f87171; font-size: 13px; font-weight: 600; margin-bottom: 12px;">
        Please enter a clear goal before starting your session.
      </div>

      <button
        id="btn-start-guardian-session"
        type="button"
        class="btn btn-primary"
        style="padding: 16px 24px; font-size: 15px; letter-spacing: 0.04em; background: #10b981; color: #052e16; font-weight: 700;"
      >
        START SESSION
      </button>
    </div>
  `;

  bindOverlayImageFallbacks(overlay);
  root.appendChild(overlay);
  checkAndHideHost();

  const closeBtn = overlay.querySelector('#btn-close-goal-prompt') as HTMLButtonElement;
  const goalInput = overlay.querySelector('#guardian-goal-input') as HTMLTextAreaElement;
  const durationBtns = Array.from(overlay.querySelectorAll('#guardian-duration-row button')) as HTMLButtonElement[];
  const customWrap = overlay.querySelector('#guardian-custom-wrap') as HTMLElement;
  const customInput = overlay.querySelector('#guardian-custom-minutes') as HTMLInputElement;
  const strictCheckbox = overlay.querySelector('#guardian-strict-checkbox') as HTMLInputElement;
  const errorEl = overlay.querySelector('#guardian-goal-error') as HTMLElement;
  const startBtn = overlay.querySelector('#btn-start-guardian-session') as HTMLButtonElement;

  setPrimaryOverlayInput(goalInput);
  const focusGoalIfNeeded = () => {
    if (!overlay.isConnected || !document.hasFocus()) return;
    if (!root.activeElement) {
      goalInput?.focus({ preventScroll: true });
    }
  };
  goalInput?.focus({ preventScroll: true });
  setTimeout(focusGoalIfNeeded, 60);
  setTimeout(focusGoalIfNeeded, 250);

  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    chrome.runtime.sendMessage({ type: 'PREWARM_AI1_STAGE1' }, () => {
      void chrome.runtime?.lastError;
    });
  }

  const showGoalError = (msg: string) => {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
    goalInput.classList.remove('shake');
    void goalInput.offsetWidth;
    goalInput.classList.add('shake');
    setTimeout(() => goalInput.classList.remove('shake'), 400);
    goalInput.focus({ preventScroll: true });
  };

  goalInput?.addEventListener('input', () => {
    if (errorEl.style.display !== 'none') {
      errorEl.style.display = 'none';
    }
  });

  const updateChipStyles = (activeBtn: HTMLButtonElement) => {
    durationBtns.forEach((b) => {
      const isSelected = b === activeBtn;
      b.classList.toggle('selected', isSelected);
      b.style.background = isSelected ? '#10b981' : 'rgba(255,255,255,0.05)';
      b.style.borderColor = isSelected ? '#10b981' : 'rgba(255,255,255,0.1)';
      b.style.color = isSelected ? '#052e16' : '#ffffff';
      b.style.fontWeight = isSelected ? '700' : '500';
    });
  };

  durationBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      updateChipStyles(btn);
      const val = btn.getAttribute('data-mins');
      if (val === 'custom') {
        isCustom = true;
        customWrap.style.display = 'flex';
        setPrimaryOverlayInput(customInput);
        customInput?.focus({ preventScroll: true });
      } else {
        isCustom = false;
        customWrap.style.display = 'none';
        selectedMinutes = parseInt(val || '45', 10);
        setPrimaryOverlayInput(goalInput);
        goalInput?.focus({ preventScroll: true });
      }
    });
  });

  const handleClose = () => {
    if (isSubmitting) return;
    unregisterKeydown();
    setPrimaryOverlayInput(null);
    overlay.remove();
    checkAndHideHost();
    if (options.onDismiss) {
      options.onDismiss();
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'GUARDIAN_DISMISS_PROMPT' }, () => {
        void chrome.runtime?.lastError;
      });
    }
  };

  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    handleClose();
  });

  // Re-focus goal input if user clicks empty overlay space
  overlay.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target === overlay || !target.closest('button, input, textarea, label')) {
      goalInput?.focus({ preventScroll: true });
    }
  });

  const handleSubmit = async () => {
    if (isSubmitting) return;
    const goalText = (goalInput?.value || '').trim();
    if (goalText.length < 2) {
      showGoalError('Please enter a clear goal before starting your session.');
      return;
    }

    const mins = isCustom
      ? Math.max(1, Math.min(240, parseInt(customInput?.value || '30', 10) || 30))
      : selectedMinutes;
    const strict = Boolean(strictCheckbox?.checked);

    isSubmitting = true;
    startBtn.disabled = true;
    startBtn.innerHTML = `<div class="spinner" style="width:18px;height:18px;border-width:2.5px;"></div> Starting focus session...`;

    const validation = options.onSubmitted
      ? { valid: true }
      : await validateGoalWithBackground(goalText);

    if (!overlay.isConnected) {
      isSubmitting = false;
      return;
    }

    if (!validation.valid) {
      isSubmitting = false;
      startBtn.disabled = false;
      startBtn.textContent = 'START SESSION';
      showGoalError(
        validation.reason || 'Please enter a meaningful task or goal to focus on.'
      );
      return;
    }

    startBtn.textContent = 'Starting focus session...';
    unregisterKeydown();
    setPrimaryOverlayInput(null);
    overlay.remove();
    checkAndHideHost();

    if (options.onSubmitted) {
      options.onSubmitted(goalText, mins, strict);
    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(
        {
          type: 'START_GUARDIAN_SESSION',
          goal: goalText,
          durationMinutes: mins,
          strictMode: strict,
        },
        () => {
          void chrome.runtime?.lastError;
        }
      );
    }
  };

  startBtn?.addEventListener('click', () => {
    void handleSubmit();
  });
  const unregisterKeydown = registerShadowKeydownHandler('focus-goal-prompt-overlay', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleClose();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  });
}

export function hideGoalPromptOverlay() {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const existing = root.getElementById('focus-goal-prompt-overlay');
  if (existing) {
    existing.remove();
    checkAndHideHost();
  }
}
