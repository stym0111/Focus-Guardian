(() => {
  'use strict';

  const step1 = document.getElementById('step-1');
  const step2 = document.getElementById('step-2');
  const step3 = document.getElementById('step-3');
  const stepComplete = document.getElementById('step-complete');

  const backBtn = document.getElementById('back-btn');
  const stepSeg1 = document.getElementById('step-seg-1');
  const stepSeg2 = document.getElementById('step-seg-2');
  const stepSeg3 = document.getElementById('step-seg-3');
  const stepCounter = document.getElementById('step-counter');

  const armBtn = document.getElementById('arm-btn');
  const safeguardsContinueBtn = document.getElementById('safeguards-continue-btn');

  // Step 2: Safeguards controls
  const grayscaleCard = document.getElementById('grayscale-card');
  const grayscaleToggle = document.getElementById('grayscale-mode-toggle');
  const askEveryTimeCard = document.getElementById('ask-everytime-card');
  const askEveryTimeToggle = document.getElementById('ask-everytime-toggle');
  const incognitoCard = document.getElementById('incognito-card');
  const incognitoToggle = document.getElementById('incognito-mode-toggle');
  const incognitoStatusPill = document.getElementById('incognito-status-pill');
  const uninstallCard = document.getElementById('uninstall-card');
  const uninstallToggle = document.getElementById('uninstall-protection-toggle');
  const uninstallStatusPill = document.getElementById('uninstall-status-pill');

  // Step 3: Commitment form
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
    grayscaleMode: false,
    askEveryTime: true,
    isIncognitoAllowed: false,
    isAdminInstalled: false,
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

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      if (
        typeof chrome === 'undefined' ||
        !chrome.runtime ||
        typeof chrome.runtime.sendMessage !== 'function'
      ) {
        resolve({ ok: true, previewOnly: true });
        return;
      }
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime?.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function updateSafeguardsUI() {
    if (grayscaleToggle && grayscaleCard) {
      grayscaleToggle.setAttribute('aria-checked', String(state.grayscaleMode));
      grayscaleCard.classList.toggle('is-enabled', state.grayscaleMode);
    }

    if (askEveryTimeToggle && askEveryTimeCard) {
      askEveryTimeToggle.setAttribute('aria-checked', String(state.askEveryTime));
      askEveryTimeCard.classList.toggle('is-enabled', state.askEveryTime);
    }

    if (incognitoToggle && incognitoCard) {
      incognitoToggle.setAttribute('aria-checked', String(state.isIncognitoAllowed));
      incognitoCard.classList.toggle('is-enabled', state.isIncognitoAllowed);
    }
    if (incognitoStatusPill) {
      incognitoStatusPill.textContent = state.isIncognitoAllowed ? 'Allowed' : 'Off';
    }

    if (uninstallToggle && uninstallCard) {
      uninstallToggle.setAttribute('aria-checked', String(state.isAdminInstalled));
      uninstallCard.classList.toggle('is-enabled', state.isAdminInstalled);
    }
    if (uninstallStatusPill) {
      uninstallStatusPill.textContent = state.isAdminInstalled ? 'Active' : 'Off';
    }
  }

  function persistSafeguardSettings() {
    return sendRuntimeMessage({
      type: 'UPDATE_WELCOME_SETTINGS',
      patches: {
        grayscaleMode: state.grayscaleMode,
        askEveryTime: state.askEveryTime,
      },
    });
  }

  function refreshExternalSafeguardStates() {
    if (typeof chrome !== 'undefined' && chrome.extension?.isAllowedIncognitoAccess) {
      chrome.extension.isAllowedIncognitoAccess((allowed) => {
        state.isIncognitoAllowed = Boolean(allowed);
        updateSafeguardsUI();
      });
    }
    if (typeof chrome !== 'undefined' && chrome.management?.getSelf) {
      chrome.management.getSelf((info) => {
        state.isAdminInstalled = Boolean(info && info.installType === 'admin');
        updateSafeguardsUI();
      });
    }
  }

  async function hydrateSavedSafeguards() {
    const res = await sendRuntimeMessage({ type: 'GET_WELCOME_SETTINGS' });
    if (res && res.settings) {
      if (typeof res.settings.grayscaleMode === 'boolean') {
        state.grayscaleMode = res.settings.grayscaleMode;
      }
      if (typeof res.settings.askEveryTime === 'boolean') {
        state.askEveryTime = res.settings.askEveryTime;
      }
      updateSafeguardsUI();
    }
    refreshExternalSafeguardStates();
  }

  function handleIncognitoToggle() {
    const next = !state.isIncognitoAllowed;
    const extensionId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
    if (!extensionId || typeof chrome === 'undefined' || !chrome.tabs?.create) {
      window.alert('Incognito permissions can only be configured inside the Chrome extension.');
      return;
    }

    const url = `chrome://extensions/?id=${extensionId}`;
    const guidance = next
      ? 'On the next page, find "Allow in Incognito" option and enable it.'
      : 'On the next page, find "Allow in Incognito" option and disable it.';

    window.alert(guidance);
    chrome.tabs.create({ url });
  }

  function openUninstallProtection() {
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('uninstall-protection.html')
        : '/uninstall-protection.html';

    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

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
      { id: 3, el: step3 },
      { id: 4, el: stepComplete },
    ];

    panels.forEach(({ id, el }) => {
      if (!el) return;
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

    backBtn.classList.toggle('is-hidden', targetStep !== 2 && targetStep !== 3);
    if (targetStep === 3) {
      void sendRuntimeMessage({ type: 'PREWARM_AI1_STAGE1' });
    }

    if (targetStep === 1) {
      backBtn.setAttribute('aria-label', 'Go back');
      stepSeg1.className = 'step-segment is-active';
      stepSeg2.className = 'step-segment';
      stepSeg3.className = 'step-segment';
      stepCounter.textContent = 'Step 1 of 3';
    } else if (targetStep === 2) {
      backBtn.setAttribute('aria-label', 'Go back to introduction');
      stepSeg1.className = 'step-segment is-done';
      stepSeg2.className = 'step-segment is-active';
      stepSeg3.className = 'step-segment';
      stepCounter.textContent = 'Step 2 of 3';
      refreshExternalSafeguardStates();
    } else if (targetStep === 3) {
      backBtn.setAttribute('aria-label', 'Go back to safeguards');
      stepSeg1.className = 'step-segment is-done';
      stepSeg2.className = 'step-segment is-done';
      stepSeg3.className = 'step-segment is-active';
      stepCounter.textContent = 'Step 3 of 3';
      window.setTimeout(() => {
        goalInput.focus();
      }, 120);
    } else {
      stepSeg1.className = 'step-segment is-done';
      stepSeg2.className = 'step-segment is-done';
      stepSeg3.className = 'step-segment is-done';
      stepCounter.textContent = 'Ready';
    }
  }

  // Auto-grow textarea smoothly
  function resizeGoalInput() {
    goalInput.style.height = 'auto';
    goalInput.style.height = `${Math.min(Math.max(goalInput.scrollHeight, 76), 180)}px`;
  }

  // Step 1 -> Step 2
  armBtn.addEventListener('click', () => {
    setStep(2);
  });

  // Back button navigation
  backBtn.addEventListener('click', () => {
    if (state.currentStep === 3) {
      setStep(2);
    } else if (state.currentStep === 2) {
      setStep(1);
    }
  });

  // Step 2: Safeguard toggles
  function bindToggleCard(card, toggle, handler) {
    if (!card || !toggle) return;
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      handler();
    });
    card.addEventListener('click', (event) => {
      if (event.target === toggle || toggle.contains(event.target)) return;
      handler();
    });
  }

  bindToggleCard(grayscaleCard, grayscaleToggle, () => {
    state.grayscaleMode = !state.grayscaleMode;
    updateSafeguardsUI();
    void persistSafeguardSettings();
  });

  bindToggleCard(askEveryTimeCard, askEveryTimeToggle, () => {
    state.askEveryTime = !state.askEveryTime;
    updateSafeguardsUI();
    void persistSafeguardSettings();
  });

  bindToggleCard(incognitoCard, incognitoToggle, handleIncognitoToggle);
  bindToggleCard(uninstallCard, uninstallToggle, openUninstallProtection);

  window.addEventListener('focus', refreshExternalSafeguardStates);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshExternalSafeguardStates();
    }
  });

  if (safeguardsContinueBtn) {
    safeguardsContinueBtn.addEventListener('click', async () => {
      await persistSafeguardSettings();
      setStep(3);
    });
  }

  // Step 3: Goal & Focus Session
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

      setStep(4);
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
    setStep(3);
  });

  // Trigger Gemini Nano download on the first click in onboarding when downloadable & enabled
  function setupFirstClickLocalModelWarmup() {
    try {
      const lm = globalThis.LanguageModel;
      if (!lm || typeof lm.availability !== 'function' || typeof lm.create !== 'function') {
        return;
      }

      const expectedOpts = {
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      };
      let readyToTrigger = false;

      const checkReady = async () => {
        try {
          if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            const res = await chrome.storage.local
              .get(['settings', 'localAiDownloadState'])
              .catch(() => null);
            const mode = res?.settings?.aiInferenceMode || 'prefer_on_device';
            if (mode !== 'prefer_on_device' && mode !== 'only_on_device') return;
            if (res?.localAiDownloadState?.dismissed || res?.localAiDownloadState?.startedAt) {
              return;
            }
          }
          const availability = await lm.availability(expectedOpts);
          if (availability === 'downloadable' || availability === 'after-download') {
            readyToTrigger = true;
          }
        } catch {
          readyToTrigger = false;
        }
      };

      void checkReady();

      const onFirstClick = () => {
        if (!readyToTrigger) return;
        readyToTrigger = false;
        document.removeEventListener('click', onFirstClick, true);
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          void chrome.storage.local
            .set({ localAiDownloadState: { startedAt: Date.now() } })
            .catch(() => {});
        }
        try {
          Promise.resolve(lm.create(expectedOpts))
            .then((session) => {
              try {
                session?.destroy?.();
              } catch {
                // Ignore cleanup errors
              }
              if (state.currentStep >= 3) {
                void sendRuntimeMessage({ type: 'PREWARM_AI1_STAGE1' });
              }
            })
            .catch(() => {});
        } catch {
          // Ignore creation errors if browser lacks user activation
        }
      };

      document.addEventListener('click', onFirstClick, { capture: true });
    } catch {
      // Ignore Prompt API probe errors
    }
  }

  // Initial sync
  updateSafeguardsUI();
  updateDurationUI();
  updateStrictUI();
  void hydrateSavedSafeguards();
  setupFirstClickLocalModelWarmup();
})();
