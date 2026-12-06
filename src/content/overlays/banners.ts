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
