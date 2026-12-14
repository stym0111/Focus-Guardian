import { getShadowRoot, lockScroll, setPrimaryOverlayInput } from '../bridge';
import { bindOverlayImageFallbacks } from './brandLogo';

export function showManualSessionTimer(domain: string) {
  const root = getShadowRoot();
  if (root.getElementById('focus-session-timer')) return;
  lockScroll();

  const overlay = document.createElement('div');
  overlay.id = 'focus-session-timer';
  overlay.className = 'overlay';

  const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;

  overlay.innerHTML = `
    <div class="content-container">
      <img src="${faviconUrl}" class="domain-logo" alt="${domain} icon">
      <h2 class="title">${chrome?.i18n?.getMessage('csSetIntention') || 'Set Intention'}</h2>
      <p class="subtitle">${(chrome?.i18n?.getMessage('csTimeNeeded') || 'How much time do you actually need on {domain}?').replace('{domain}', domain)}</p>
      
      <div class="chip-grid">
        <button class="time-chip" data-time="5">${chrome?.i18n?.getMessage('cs5Min') || '5 Min'}</button>
        <button class="time-chip" data-time="15">${chrome?.i18n?.getMessage('cs15Min') || '15 Min'}</button>
        <button class="time-chip" data-time="30">${chrome?.i18n?.getMessage('cs30Min') || '30 Min'}</button>
        <button class="time-chip" data-time="60">${chrome?.i18n?.getMessage('cs1Hour') || '1 Hour'}</button>
      </div>
      
      <div style="margin-bottom: 24px; width: 100%;">
        <input type="number" id="custom-time-input" placeholder="${chrome?.i18n?.getMessage('csCustomTime') || 'Custom time (minutes)'}" style="width: 100%; padding: 12px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); background: rgba(0,0,0,0.2); color: white; outline: none; font-size: 14px;" />
      </div>
      
      <button id="session-start" class="btn btn-primary" disabled>${chrome?.i18n?.getMessage('csStartSession') || 'Start Session'} (10s)</button>
      <button id="session-cancel" class="btn btn-peek" style="margin-top:24px;">${chrome?.i18n?.getMessage('csNevermindLeave') || 'Nevermind, leave site.'}</button>
    </div>
  `;

  bindOverlayImageFallbacks(overlay);
  root.appendChild(overlay);

  let selectedTime = 0;
  let cooldownTimeLeft = 10;
  let hasValidTime = false;

  const chips = overlay.querySelectorAll('.time-chip');
  const startBtn = overlay.querySelector('#session-start') as HTMLButtonElement;
  const cancelBtn = overlay.querySelector('#session-cancel') as HTMLButtonElement;
  const customInput = overlay.querySelector('#custom-time-input') as HTMLInputElement;
  setPrimaryOverlayInput(customInput);

  const updateStartButtonState = () => {
    if (cooldownTimeLeft > 0) {
      startBtn.disabled = true;
      startBtn.innerHTML = `${chrome?.i18n?.getMessage('csStartSession') || 'Start Session'} (${cooldownTimeLeft}s)`;
    } else {
      if (hasValidTime) {
        startBtn.disabled = false;
        startBtn.innerHTML = chrome?.i18n?.getMessage('csStartSession') || 'Start Session';
      } else {
        startBtn.disabled = true;
        startBtn.innerHTML = chrome?.i18n?.getMessage('csStartSession') || 'Start Session';
      }
    }
  };

  const cooldownInterval = setInterval(() => {
    cooldownTimeLeft--;
    if (cooldownTimeLeft <= 0) {
      clearInterval(cooldownInterval);
    }
    updateStartButtonState();
  }, 1000);

  chips.forEach(chip => {
    chip.addEventListener('click', (e) => {
      chips.forEach(c => c.classList.remove('selected'));
      customInput.value = '';
      const target = e.target as HTMLElement;
      target.classList.add('selected');
      selectedTime = parseInt(target.getAttribute('data-time') || '5');
      hasValidTime = true;
      updateStartButtonState();
    });
  });

  customInput.addEventListener('input', (e) => {
    chips.forEach(c => c.classList.remove('selected'));
    const val = parseInt((e.target as HTMLInputElement).value);
    if (!isNaN(val) && val > 0) {
      selectedTime = val;
      hasValidTime = true;
    } else {
      selectedTime = 0;
      hasValidTime = false;
    }
    updateStartButtonState();
  });

  startBtn.addEventListener('click', () => {
    if (!selectedTime || cooldownTimeLeft > 0) return;
    clearInterval(cooldownInterval);
    startBtn.disabled = true;
    startBtn.innerHTML = `<div class="spinner"></div> ${chrome?.i18n?.getMessage('csCommitting') || 'Committing...'}`;
    chrome.runtime.sendMessage({ type: 'START_MANUAL_SESSION', domain, duration: selectedTime * 60 }, () => {
      window.location.reload();
    });
  });

  cancelBtn.addEventListener('click', () => {
    clearInterval(cooldownInterval);
    window.history.length > 1 ? window.history.back() : window.location.href = chrome.runtime.getURL('index.html');
  });

  const cleanupObserver = new MutationObserver(() => {
    if (!root.getElementById('focus-session-timer')) {
      clearInterval(cooldownInterval);
      cleanupObserver.disconnect();
    }
  });
  cleanupObserver.observe(root, { childList: true, subtree: false });
}
