(() => {
  'use strict';

  const step1 = document.getElementById('step-1');
  const step2 = document.getElementById('step-2');
  const stepComplete = document.getElementById('step-complete');

  const backBtn = document.getElementById('back-btn');
  const stepSeg1 = document.getElementById('step-seg-1');
  const stepSeg2 = document.getElementById('step-seg-2');
  const stepCounter = document.getElementById('step-counter');

  const armBtn = document.getElementById('arm-btn');
  const form = document.getElementById('commitment-form');
  const goalInput = document.getElementById('goal-input');
  const textareaShell = document.getElementById('textarea-shell');
  const goalError = document.getElementById('goal-error');

  const durationButtons = Array.from(document.querySelectorAll('.duration-option'));
  const durationReadout = document.getElementById('duration-readout');
  const customWrap = document.getElementById('custom-duration-wrap');
  const customInput = document.getElementById('custom-minutes-input');
  const decBtn = document.getElementById('dec-minutes-btn');
  const incBtn = document.getElementById('inc-minutes-btn');

  const strictCard = document.getElementById('strict-card');
  const strictToggle = document.getElementById('strict-mode-toggle');
  const startSessionBtn = document.getElementById('start-session-btn');
  const startSessionLabel = document.getElementById('start-session-label');

  const summaryGoalText = document.getElementById('summary-goal-text');
  const summaryDurationText = document.getElementById('summary-duration-text');
  const summaryStrictText = document.getElementById('summary-strict-text');
  const closeTabBtn = document.getElementById('close-tab-btn');
  const editCommitmentBtn = document.getElementById('edit-commitment-btn');

  const state = {
    currentStep: 1,
    durationMode: '45',
    customMinutes: 90,
    strictMode: false,
    hasStartedSession: false,
    isSubmitting: false,
  };

  // Graceful logo fallback (CSP-safe without inline onerror)
  document.querySelectorAll('.brand-logo').forEach((img) => {
    img.addEventListener('error', () => {
      const wrapper = img.closest('.logo-wrap');
      if (wrapper) wrapper.classList.add('has-fallback');
    });
  });

  function getSelectedMinutes() {
    if (state.durationMode === 'custom') {
      const parsed = parseInt(customInput.value, 10);
      if (Number.isNaN(parsed)) return 45;
      return Math.min(360, Math.max(5, parsed));
    }
    return parseInt(state.durationMode, 10);
  }

  function formatDuration(minutes) {
    if (minutes < 60) {
      return `${minutes} minutes`;
    }
    const hrs = Math.floor(minutes / 60);
    const rem = minutes % 60;
    if (rem === 0) {
      return hrs === 1 ? '1 hour' : `${hrs} hours`;
    }
    return `${hrs}h ${rem}m`;
  }

  function updateDurationUI() {
    const minutes = getSelectedMinutes();
    durationReadout.textContent = formatDuration(minutes);

    durationButtons.forEach((btn) => {
      const isSelected = btn.dataset.minutes === state.durationMode;
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });

    const isCustom = state.durationMode === 'custom';
    customWrap.hidden = !isCustom;
  }

  function updateStrictUI() {
    strictToggle.setAttribute('aria-checked', String(state.strictMode));
    strictCard.classList.toggle('is-enabled', state.strictMode);
  }

  function setStep(targetStep) {
    state.currentStep = targetStep;

    const panels = [
      { id: 1, el: step1 },
      { id: 2, el: step2 },
      { id: 3, el: stepComplete },
    ];

    panels.forEach(({ id, el }) => {
      if (id === targetStep) {
        el.hidden = false;
        requestAnimationFrame(() => {
          el.classList.add('is-active');
        });
      } else {
        el.classList.remove('is-active');
        el.hidden = true;
      }
    });

    // Update top header indicator
    backBtn.classList.toggle('is-hidden', targetStep !== 2);

    if (targetStep === 1) {
      stepSeg1.className = 'step-segment is-active';
      stepSeg2.className = 'step-segment';
      stepCounter.textContent = 'Step 1 of 2';
    } else if (targetStep === 2) {
      stepSeg1.className = 'step-segment is-done';
      stepSeg2.className = 'step-segment is-active';
      stepCounter.textContent = 'Step 2 of 2';
      window.setTimeout(() => {
        goalInput.focus();
      }, 120);
    } else {
      stepSeg1.className = 'step-segment is-done';
      stepSeg2.className = 'step-segment is-done';
      stepCounter.textContent = 'Ready';
    }
  }

  // Auto-grow textarea smoothly
  function resizeGoalInput() {
    goalInput.style.height = 'auto';
    goalInput.style.height = `${Math.min(Math.max(goalInput.scrollHeight, 76), 180)}px`;
  }

  // Event listeners
  armBtn.addEventListener('click', () => {
    setStep(2);
  });

  backBtn.addEventListener('click', () => {
    setStep(1);
  });

  goalInput.addEventListener('input', () => {
    resizeGoalInput();
    if (goalInput.value.trim().length > 0) {
      textareaShell.classList.remove('has-error');
      goalError.textContent = '';
    }
  });

  durationButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.durationMode = btn.dataset.minutes || '45';
      updateDurationUI();
      if (state.durationMode === 'custom') {
        customInput.focus();
        customInput.select();
      }
    });
  });

  function adjustCustomMinutes(delta) {
    const current = getSelectedMinutes();
    const next = Math.min(360, Math.max(5, current + delta));
    state.customMinutes = next;
    customInput.value = String(next);
    updateDurationUI();
  }

  decBtn.addEventListener('click', () => adjustCustomMinutes(-5));
  incBtn.addEventListener('click', () => adjustCustomMinutes(5));

  customInput.addEventListener('input', () => {
    const parsed = parseInt(customInput.value, 10);
    if (!Number.isNaN(parsed)) {
      state.customMinutes = parsed;
      durationReadout.textContent = formatDuration(Math.min(360, Math.max(5, parsed)));
    }
  });

  customInput.addEventListener('blur', () => {
    const clamped = getSelectedMinutes();
    state.customMinutes = clamped;
    customInput.value = String(clamped);
    updateDurationUI();
  });

  function toggleStrictMode() {
    state.strictMode = !state.strictMode;
    updateStrictUI();
  }

  strictToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleStrictMode();
  });

  strictCard.addEventListener('click', (event) => {
    if (event.target === strictToggle || strictToggle.contains(event.target)) return;
    toggleStrictMode();
  });

  function startDeepWorkSession(payload) {
    return new Promise((resolve, reject) => {
      if (
        typeof chrome === 'undefined' ||
        !chrome.runtime ||
        typeof chrome.runtime.sendMessage !== 'function'
      ) {
        resolve({ ok: true, previewOnly: true });
        return;
      }

      chrome.runtime.sendMessage(
        {
          type: 'START_GUARDIAN_SESSION',
          goal: payload.goal,
          durationMinutes: payload.durationMinutes,
          strictMode: payload.strictMode,
          replaceExisting: payload.replaceExisting,
        },
        (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            reject(new Error(lastError.message || 'Could not reach Focus Guardian background service.'));
            return;
          }
          if (!response || response.ok === false) {
            reject(new Error('Could not start your focus session. Please try again.'));
            return;
          }
          resolve(response);
        }
      );
    });
  }

  function closeCurrentTab() {
    if (
      typeof chrome !== 'undefined' &&
      chrome.tabs &&
      typeof chrome.tabs.getCurrent === 'function' &&
      typeof chrome.tabs.remove === 'function'
    ) {
      chrome.tabs.getCurrent((tab) => {
        if (!chrome.runtime?.lastError && tab && tab.id !== undefined) {
          chrome.tabs.remove(tab.id);
        } else {
          window.close();
        }
      });
      return;
    }
    window.close();
  }

  function setSubmitting(isSubmitting) {
    state.isSubmitting = isSubmitting;
    if (startSessionBtn) {
      startSessionBtn.disabled = isSubmitting;
    }
    if (startSessionLabel) {
      if (isSubmitting) {
        startSessionLabel.textContent = 'Starting session...';
      } else {
        startSessionLabel.textContent = state.hasStartedSession
          ? 'Update Focus Session'
          : 'Start Focus Session';
      }
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.isSubmitting) return;

    const goalText = goalInput.value.trim();

    if (!goalText) {
      textareaShell.classList.add('has-error');
      goalError.textContent = 'Write a brief goal so Focus Guardian knows what to protect.';
      goalInput.focus();
      return;
    }

    const minutes = getSelectedMinutes();
    textareaShell.classList.remove('has-error');
    goalError.textContent = '';
    setSubmitting(true);

    try {
      await startDeepWorkSession({
        goal: goalText,
        durationMinutes: minutes,
        strictMode: state.strictMode,
        replaceExisting: state.hasStartedSession,
      });

      state.hasStartedSession = true;
      summaryGoalText.textContent = goalText;
      summaryDurationText.textContent = formatDuration(minutes);
      summaryStrictText.textContent = state.strictMode
        ? 'Strict Mode enabled'
        : 'Balanced protection';

      setStep(3);
    } catch (err) {
      goalError.textContent =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to start focus session. Please try again.';
    } finally {
      setSubmitting(false);
    }
  });

  if (closeTabBtn) {
    closeTabBtn.addEventListener('click', () => {
      closeCurrentTab();
    });
  }

  editCommitmentBtn.addEventListener('click', () => {
    setSubmitting(false);
    setStep(2);
  });

  // Initial sync
  updateDurationUI();
  updateStrictUI();
})();
