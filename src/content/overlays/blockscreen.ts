import {
  getShadowRoot,
  hasExistingShadowRoot,
  checkAndHideHost,
  lockScroll,
  setPrimaryOverlayInput,
  registerShadowKeydownHandler,
  getContentRuntimeHooks,
} from '../bridge';
import { QUOTES, AllowedUrlItem, OverlayType } from '../types';
import { verifyPassword } from '../../lib/password';
import { bindOverlayImageFallbacks } from './brandLogo';

export interface AIBlockOptions {
  goal?: string;
  strictMode?: boolean;
  autoTriggered?: boolean;
  isStreaming?: boolean;
  onAppeal?: () => void;
  onMistake?: () => void;
}

function renderBlockReason(reasonEl: HTMLElement, text: string, isStreaming: boolean) {
  reasonEl.textContent = '';
  const trimmed = (text || '').trimStart();

  if (!trimmed && isStreaming) {
    const placeholder = document.createElement('span');
    placeholder.className = 'fg-stream-placeholder';
    placeholder.textContent = 'Checking why this pulls you off track';
    const caret = document.createElement('span');
    caret.className = 'fg-stream-caret';
    reasonEl.append(placeholder, caret);
    return;
  }

  const textSpan = document.createElement('span');
  textSpan.textContent = trimmed;
  reasonEl.appendChild(textSpan);

  if (isStreaming) {
    const caret = document.createElement('span');
    caret.className = 'fg-stream-caret';
    reasonEl.appendChild(caret);
  }
}

export function updateBlockscreenReason(reason: string, done: boolean = true) {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const overlay = root.getElementById('focus-blockscreen-overlay');
  const reasonEl = overlay?.querySelector('#fg-block-reason') as HTMLElement | null;
  if (!reasonEl) return;
  renderBlockReason(reasonEl, reason, !done);
}

function pauseActiveMedia() {
  try {
    document.querySelectorAll('video, audio').forEach((mediaEl) => {
      const media = mediaEl as HTMLMediaElement;
      if (typeof media.pause === 'function' && !media.paused) {
        media.pause();
      }
    });
  } catch {
    // Ignore media pause errors on restricted elements
  }
}

export function showBlockscreenOverlay(
  domain: string,
  message: string, 
  type: OverlayType = 'rule', 
  ruleName: string = '', 
  allowedUrls: AllowedUrlItem[] = [], 
  passwordValue: string = '',
  canWrapUp: boolean = false,
  onWrapUpActivated?: (durationMs: number) => void,
  aiOptions?: AIBlockOptions
) {
  const root = getShadowRoot();
  const existing = root.getElementById('focus-blockscreen-overlay');
  if (existing) {
    // Allow upgrading an existing overlay when AI options change
    if (type === 'ai-block') {
      existing.remove();
    } else {
      return;
    }
  }
  lockScroll();
  pauseActiveMedia();

  const overlay = document.createElement('div');
  overlay.id = 'focus-blockscreen-overlay';
  overlay.className = 'overlay';
  overlay.dataset.overlayType = type;

  const randomQuote = QUOTES[Math.floor(Math.random() * QUOTES.length)];
  const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;

  // Provide rule context
  let primaryMessage = message;
  if (type === 'rule' && ruleName) {
    primaryMessage = (chrome?.i18n?.getMessage('csBlockedByRule') || 'Blocked by rule: {ruleName}').replace('{ruleName}', ruleName);
  }

  let allowedUrlsHtml = '';
  if (allowedUrls && allowedUrls.length > 0) {
    // Unique URLs
    const uniqueAllowed = Array.from(new Map(allowedUrls.map(item => [item.url, item])).values());
    allowedUrlsHtml = `
      <div style="margin: 24px auto; padding: 16px; background: rgba(0,0,0,0.5); border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); width: 100%; max-width: 400px; text-align: left;">
        <h3 style="font-size: 11px; font-weight: 700; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.05em; margin: 0 0 12px 0;">Allowed Exceptions</h3>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${uniqueAllowed.map((u: any) => `
            <a href="${u.url.startsWith('/') ? window.location.origin + u.url : (u.url.startsWith('http') ? u.url : 'https://' + u.url)}" target="_self" style="color: #6366f1; text-decoration: none; font-size: 14px; font-weight: 500; font-family: 'Inter', sans-serif; padding: 12px 16px; background: rgba(255,255,255,0.03); border-radius: 8px; transition: background 0.2s; display: flex; align-items: center; justify-content: space-between;">
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 90%;">${u.name}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.5;"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
            </a>
          `).join('')}
        </div>
      </div>
    `;
  }

  let passwordHtml = '';
  if (passwordValue) {
    passwordHtml = `
      <div id="password-block-container" style="width: 100%; max-width: 320px; display: flex; flex-direction: column; gap: 12px; margin: 24px auto 0 auto; box-sizing: border-box;">
        <div style="position: relative; width: 100%; display: flex; align-items: center;">
          <input type="password" id="overlay-password-input" class="input-field" placeholder="Enter password to unlock" style="margin-bottom: 0px; padding-right: 48px; width: 100%; font-size: 18px;" />
          <button id="btn-toggle-password-visibility" type="button" style="position: absolute; right: 16px; top: 50%; transform: translateY(-50%); background: none; border: none; cursor: pointer; color: rgba(255,255,255,0.4); padding: 4px; display: flex; align-items: center; justify-content: center; outline: none; z-index: 10;">
            <svg id="eye-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
              <line x1="1" y1="1" x2="23" y2="23"></line>
            </svg>
          </button>
        </div>
        <button id="btn-submit-password" class="btn btn-primary">Unlock Site</button>
        <span id="password-error" style="color: #ef4444; font-size: 14px; font-weight: 600; display: none; text-align: center; margin-top: 4px;">Incorrect Password. Try again.</span>
      </div>
    `;
  }

  // Wrap-up button is only presented if password is NOT required AND wrap-up is eligible (in-flight session and not exhausted)
  const wrapUpButtonHtml = (!passwordValue && canWrapUp) ? `
    <button id="btn-wrapup" class="btn-wrapup" title="Take 2 minutes to save your work before this site is permanently locked for the session">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10"></circle>
        <polyline points="12 6 12 12 16 14"></polyline>
      </svg>
      ${chrome?.i18n?.getMessage('csWrapUpButton') || "2 Minutes to Save & Finish"}
    </button>
  ` : '';

  const isAIBlock = type === 'ai-block';
  const isStrictAI = Boolean(aiOptions?.strictMode);

  const goalBannerHtml = (isAIBlock && aiOptions?.goal) ? `
    <div style="margin: 0 auto 24px auto; padding: 12px 18px; border-radius: 12px; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.25); color: #a7f3d0; font-size: 14px; max-width: 460px; line-height: 1.45;">
      <strong style="color: #34d399; font-weight: 700;">Current Goal:</strong> ${aiOptions.goal.replace(/</g, '&lt;').replace(/>/g, '&gt;')}
    </div>
  ` : '';

  const appealButtonHtml = isAIBlock
    ? isStrictAI
      ? `
    <div style="display: flex; flex-direction: column; gap: 10px; align-items: center; margin-top: 8px; width: 100%; max-width: 440px;">
      <div style="display: flex; flex-wrap: wrap; gap: 10px; width: 100%;">
        <button id="btn-guardian-back" type="button" class="btn btn-secondary" style="flex: 1; padding: 15px 16px; font-size: 14px;">
          Go Back
        </button>
        <button id="btn-guardian-appeal" type="button" class="btn btn-primary" style="flex: 1.8; padding: 15px 20px; font-size: 15px; background: #10b981; color: #052e16; font-weight: 700;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
          Appeal with Guardian AI
        </button>
      </div>
    </div>
  `
      : `
    <div style="display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-top: 8px; width: 100%; max-width: 440px;">
      <button id="btn-guardian-back" type="button" class="btn btn-secondary" style="flex: 1; padding: 15px 18px; font-size: 14px;">
        Go Back
      </button>
      <button id="btn-guardian-mistake" type="button" class="btn btn-primary" style="flex: 1.5; padding: 15px 22px; font-size: 15px; background: #10b981; color: #052e16; font-weight: 700;" title="Allow this specific page for this session">
        This was a mistake!
      </button>
    </div>
  `
    : '';

  overlay.innerHTML = `
    <div class="content-container">
      <img src="${faviconUrl}" class="domain-logo" alt="${domain} icon">
      <h1 class="title">${domain}</h1>
      <p id="fg-block-reason" class="subtitle" style="margin-bottom: 24px; min-height: 1.6em;"></p>
      
      ${goalBannerHtml}

      <div id="block-timer-container" style="display: none;">
        <div class="timer-value" id="block-timer-display">--:--</div>
      </div>

      ${allowedUrlsHtml}

      ${passwordHtml}

      ${appealButtonHtml}

      ${wrapUpButtonHtml}
      
      <div class="quote-box">"${randomQuote}"</div>
    </div>
  `;

  bindOverlayImageFallbacks(overlay);
  root.appendChild(overlay);

  const reasonEl = overlay.querySelector('#fg-block-reason') as HTMLElement | null;
  if (reasonEl) {
    renderBlockReason(reasonEl, primaryMessage, Boolean(aiOptions?.isStreaming));
  }

  const timerContainer = overlay.querySelector('#block-timer-container') as HTMLElement;
  const timerDisplay = overlay.querySelector('#block-timer-display') as HTMLElement;
  const btnWrapUp = overlay.querySelector('#btn-wrapup') as HTMLButtonElement;
  const btnAppeal = overlay.querySelector('#btn-guardian-appeal') as HTMLButtonElement;
  const btnMistake = overlay.querySelector('#btn-guardian-mistake') as HTMLButtonElement;
  const btnBack = overlay.querySelector('#btn-guardian-back') as HTMLButtonElement;

  if (btnAppeal && aiOptions?.onAppeal) {
    const originalAppealHtml = btnAppeal.innerHTML;
    btnAppeal.addEventListener('click', () => {
      aiOptions.onAppeal?.();
      btnAppeal.disabled = true;
      btnAppeal.textContent = 'Opening Guardian AI...';
      setTimeout(() => {
        if (btnAppeal.isConnected) {
          btnAppeal.disabled = false;
          btnAppeal.innerHTML = originalAppealHtml;
        }
      }, 1500);
    });
  }

  if (btnMistake && aiOptions?.onMistake) {
    btnMistake.addEventListener('click', () => {
      btnMistake.disabled = true;
      btnMistake.textContent = 'Continuing...';
      aiOptions.onMistake?.();
    });
  }

  if (btnBack) {
    btnBack.addEventListener('click', () => {
      if (window.history.length > 1) {
        window.history.back();
      } else {
        window.close();
      }
    });
  }

  if (btnWrapUp) {
    btnWrapUp.addEventListener('click', () => {
      overlay.remove();
      checkAndHideHost();
      const WRAPUP_DURATION = 120000; // 2 minutes (120s)
      if (onWrapUpActivated) {
        onWrapUpActivated(WRAPUP_DURATION);
      }
    });
  }

  if (passwordValue) {
    const inputEl = overlay.querySelector('#overlay-password-input') as HTMLInputElement;
    const submitBtn = overlay.querySelector('#btn-submit-password') as HTMLButtonElement;
    const errorSpan = overlay.querySelector('#password-error') as HTMLElement;
    const toggleBtn = overlay.querySelector('#btn-toggle-password-visibility') as HTMLButtonElement;
    const eyeIcon = overlay.querySelector('#eye-icon') as HTMLElement;

    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (inputEl.type === 'password') {
          inputEl.type = 'text';
          eyeIcon.innerHTML = `
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          `;
        } else {
          inputEl.type = 'password';
          eyeIcon.innerHTML = `
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
            <line x1="1" y1="1" x2="23" y2="23"></line>
          `;
        }
      });
    }

    const handleUnlock = () => {
      const enteredPassword = inputEl.value;
      if (verifyPassword(enteredPassword, passwordValue)) {
        chrome.runtime.sendMessage({ type: 'PASSWORD_PASSED', host: window.location.hostname }, () => {
          overlay.remove();
          checkAndHideHost();
        });
      } else {
        errorSpan.style.display = 'block';
        inputEl.classList.add('shake');
        setTimeout(() => inputEl.classList.remove('shake'), 400);
      }
    };

    setPrimaryOverlayInput(inputEl);
    inputEl.focus({ preventScroll: true });

    const unregisterKeydown = registerShadowKeydownHandler('focus-blockscreen-overlay', (e) => {
      if (e.key === 'Enter' && root.activeElement === inputEl) {
        e.preventDefault();
        handleUnlock();
      }
    });

    const cleanupPwObserver = new MutationObserver(() => {
      if (!root.getElementById('focus-blockscreen-overlay')) {
        unregisterKeydown();
        cleanupPwObserver.disconnect();
      }
    });
    cleanupPwObserver.observe(root, { childList: true, subtree: false });

    submitBtn.addEventListener('click', handleUnlock);
  }

  const updateTimer = () => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.storage?.local) {
      getContentRuntimeHooks().teardown?.();
      return;
    }
    try {
      chrome.storage.local.get(['focusSession', 'guardianSession', 'cooldowns'], (res) => {
        if (chrome.runtime?.lastError || !chrome.runtime?.id) {
          if (!chrome.runtime?.id) getContentRuntimeHooks().teardown?.();
          return;
        }
        let remainingSeconds = 0;
        const now = Date.now();

        if (type === 'focus' || type === 'ai-block') {
          const session = (res.guardianSession || res.focusSession) as any;
          const endTs = session?.endsAt || session?.endTime;
          if (session && session.isActive && endTs) {
            remainingSeconds = Math.max(0, Math.round((endTs - now) / 1000));
          }
        } else {
          const cooldowns = (res.cooldowns as { [d: string]: number }) || {};
          const siteCooldown = cooldowns[domain];
          if (siteCooldown && siteCooldown > now) {
            remainingSeconds = Math.max(0, Math.round((siteCooldown - now) / 1000));
          }
        }

        if (remainingSeconds > 0) {
          timerContainer.style.display = 'block';
          const m = Math.floor(remainingSeconds / 60);
          const s = remainingSeconds % 60;
          timerDisplay.textContent = `${m}:${s.toString().padStart(2, '0')}`;
        } else if (type === 'cooldown') {
          timerDisplay.textContent = "0:00";
        }
      });
    } catch {
      getContentRuntimeHooks().teardown?.();
    }
  };

  updateTimer();
  const interval = setInterval(updateTimer, 1000);
  
  const cleanupObserver = new MutationObserver(() => {
    if (!root.getElementById('focus-blockscreen-overlay')) {
      clearInterval(interval);
      cleanupObserver.disconnect();
    }
  });
  cleanupObserver.observe(root, { childList: true, subtree: false });
}
