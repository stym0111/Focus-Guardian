import {
  checkAndHideHost,
  getContentRuntimeHooks,
  getShadowRoot,
  setWrapUpEndTime,
  getWrapUpEndTime,
} from '../bridge';

let wrapUpIntervalId: ReturnType<typeof setInterval> | null = null;

/**
 * Shows the non-intrusive floating 2-minute wrap-up banner at the top of the page.
 */
export function showWrapUpBanner(domain: string, durationMs: number) {
  const root = getShadowRoot();
  const existingBanner = root.getElementById('focus-wrapup-banner');
  if (existingBanner) existingBanner.remove();

  setWrapUpEndTime(Date.now() + durationMs);

  const banner = document.createElement('div');
  banner.id = 'focus-wrapup-banner';
  banner.className = 'wrapup-banner';

  banner.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <polyline points="12 6 12 12 16 14"></polyline>
    </svg>
    <span>Wrap-up active: <strong id="wrapup-countdown-text">2:00</strong> remaining to save your work</span>
    <button id="btn-lock-now" class="btn-lock-now">Finish & Lock Now</button>
  `;

  root.appendChild(banner);
  checkAndHideHost();

  const timerEl = banner.querySelector('#wrapup-countdown-text') as HTMLElement;
  const lockBtn = banner.querySelector('#btn-lock-now') as HTMLButtonElement;

  const finishWrapUp = () => {
    if (wrapUpIntervalId) {
      clearInterval(wrapUpIntervalId);
      wrapUpIntervalId = null;
    }
    setWrapUpEndTime(null);
    banner.remove();
    checkAndHideHost();
    getContentRuntimeHooks().recheckBlocking?.();
  };

  if (lockBtn) {
    lockBtn.addEventListener('click', finishWrapUp);
  }

  if (wrapUpIntervalId) {
    clearInterval(wrapUpIntervalId);
  }

  wrapUpIntervalId = setInterval(() => {
    const endTime = getWrapUpEndTime();
    if (!endTime) {
      if (wrapUpIntervalId) {
        clearInterval(wrapUpIntervalId);
        wrapUpIntervalId = null;
      }
      return;
    }
    const remainingMs = endTime - Date.now();
    if (remainingMs <= 0) {
      finishWrapUp();
    } else {
      const totalSec = Math.ceil(remainingMs / 1000);
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      if (timerEl) {
        timerEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
      }
    }
  }, 1000);
}

/**
 * Shows the subtle 4-second pre-block warning toast.
 */
export function showPreBlockWarningToast(domain: string, secondsLeft: number) {
  const root = getShadowRoot();
  if (root.getElementById('focus-preblock-toast')) return;

  const toast = document.createElement('div');
  toast.id = 'focus-preblock-toast';
  toast.className = 'preblock-toast';

  const timeText = secondsLeft < 60 ? `${secondsLeft} seconds` : '1 minute';

  toast.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;">
      <circle cx="12" cy="12" r="10"></circle>
      <polyline points="12 6 12 12 16 14"></polyline>
    </svg>
    <div>
      <div style="font-weight: 600; color: #fff;">${chrome?.i18n?.getMessage('csTimeWarning') || 'Time Warning'}</div>
      <div style="color: #d4d4d8; font-size: 13px;">${timeText} left on ${domain}. Wrap up and save.</div>
    </div>
  `;

  root.appendChild(toast);
  checkAndHideHost();

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => {
      toast.remove();
      checkAndHideHost();
    }, 400);
  }, 4200);
}

/**
 * Shows a subtle, auto-dismissing toast when AI1 fails continuously during a focus session.
 */
export function showAI1UnavailableToast(message?: string) {
  const root = getShadowRoot();
  if (root.getElementById('focus-ai1-unavailable-toast')) return;

  const toast = document.createElement('div');
  toast.id = 'focus-ai1-unavailable-toast';
  toast.className = 'preblock-toast';

  toast.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;">
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
      <line x1="12" y1="9" x2="12" y2="13"></line>
      <line x1="12" y1="17" x2="12.01" y2="17"></line>
    </svg>
    <div style="flex: 1; min-width: 0;">
      <div style="font-weight: 600; color: #fff;">AI1 Tab Screening Unavailable</div>
      <div id="ai1-unavailable-msg" style="color: #d4d4d8; font-size: 13px;"></div>
    </div>
    <button id="btn-dismiss-ai1-toast" type="button" aria-label="Dismiss" style="background: transparent; border: none; color: #a1a1aa; cursor: pointer; padding: 2px 6px; font-size: 16px; line-height: 1;">&times;</button>
  `;

  const msgEl = toast.querySelector('#ai1-unavailable-msg');
  if (msgEl) {
    msgEl.textContent =
      message || 'AI1 tab screening is not working right now. Your focus session will continue.';
  }

  let removed = false;
  const dismissToast = () => {
    if (removed) return;
    removed = true;
    toast.classList.add('fade-out');
    setTimeout(() => {
      toast.remove();
      checkAndHideHost();
    }, 400);
  };

  toast.querySelector('#btn-dismiss-ai1-toast')?.addEventListener('click', dismissToast);

  root.appendChild(toast);
  checkAndHideHost();

  setTimeout(dismissToast, 5500);
}
