import {
  checkAndHideHost,
  getShadowRoot,
  hasExistingShadowRoot,
  lockScroll,
  registerShadowKeydownHandler,
  setPrimaryOverlayInput,
} from '../bridge';
import { formatDurationSeconds, parseDurationToSeconds } from '../../lib/distractingSites';
import { bindOverlayImageFallbacks, renderBrandLogo } from './brandLogo';

export interface AskEveryTimeOptions {
  domain: string;
  onCommitted?: (result: { unlimited?: boolean; expiresAt?: number | null }) => void;
}

const MIN_SECONDS = 60;
const MAX_SECONDS = 8 * 3600;

interface SavedMediaState {
  shouldResume: boolean;
  wasMuted: boolean;
}

export function hideAskEveryTimeOverlay() {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const existing = root.getElementById('focus-ask-everytime-overlay');
  if (existing) {
    existing.remove();
    checkAndHideHost();
  }
}

export function showAskEveryTimeOverlay(options: AskEveryTimeOptions) {
  const { domain } = options;
  const root = getShadowRoot();
  if (
    root.getElementById('focus-ask-everytime-overlay') ||
    root.getElementById('focus-blockscreen-overlay') ||
    root.getElementById('focus-challenge-gate') ||
    root.getElementById('focus-session-timer') ||
    root.getElementById('focus-goal-prompt-overlay') ||
    root.getElementById('focus-celebration-overlay')
  ) {
    return;
  }
  root.getElementById('focus-invite-card')?.remove();

  lockScroll();

  const trackedMedia = new Map<HTMLMediaElement, SavedMediaState>();
  let listenersDetached = false;
  let suppressMediaRestore = false;

  const silenceMediaElement = (media: HTMLMediaElement, treatAsPlaying: boolean) => {
    if (!trackedMedia.has(media)) {
      trackedMedia.set(media, {
        shouldResume: treatAsPlaying || !media.paused,
        wasMuted: media.muted,
      });
    }
    media.muted = true;
    if (!media.paused && typeof media.pause === 'function') {
      try {
        media.pause();
      } catch {
        // Ignore media pause restrictions
      }
    }
  };

  const pauseAndMuteActiveMedia = () => {
    try {
      document.querySelectorAll('video, audio').forEach((el) => {
        const media = el as HTMLMediaElement;
        if (!media.paused || media.autoplay) {
          silenceMediaElement(media, !media.paused);
        }
      });
    } catch {
      // Ignore restricted media elements
    }
  };

  const onMediaPlay = (e: Event) => {
    const target = e.target;
    if (target instanceof HTMLMediaElement) {
      silenceMediaElement(target, true);
    }
  };

  const onMediaVolumeChange = (e: Event) => {
    const target = e.target;
    if (target instanceof HTMLMediaElement && trackedMedia.has(target) && !target.muted) {
      target.muted = true;
    }
  };

  const detachMediaListeners = () => {
    if (listenersDetached) return;
    listenersDetached = true;
    document.removeEventListener('play', onMediaPlay, true);
    document.removeEventListener('playing', onMediaPlay, true);
    document.removeEventListener('volumechange', onMediaVolumeChange, true);
  };

  const restoreTrackedMedia = () => {
    detachMediaListeners();
    if (suppressMediaRestore || overlay.dataset.suppressMediaRestore === 'true') {
      trackedMedia.clear();
      return;
    }

    const hasBlockingOverlay = Boolean(
      root.getElementById('focus-blockscreen-overlay') ||
        root.getElementById('focus-challenge-gate') ||
        root.getElementById('focus-session-timer') ||
        root.getElementById('focus-interrupt-overlay')
    );
    if (hasBlockingOverlay) {
      trackedMedia.clear();
      return;
    }

    trackedMedia.forEach((saved, media) => {
      if (!media.isConnected) return;
      try {
        media.muted = saved.wasMuted;
        if (saved.shouldResume && typeof media.play === 'function') {
          void media.play().catch(() => {});
        }
      } catch {
        // Ignore autoplay/media errors
      }
    });
    trackedMedia.clear();
  };

  document.addEventListener('play', onMediaPlay, true);
  document.addEventListener('playing', onMediaPlay, true);
  document.addEventListener('volumechange', onMediaVolumeChange, true);
  pauseAndMuteActiveMedia();

  const overlay = document.createElement('div');
  overlay.id = 'focus-ask-everytime-overlay';
  overlay.className = 'overlay';

  const faviconUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
  const safeDomain = domain.replace(/</g, '&lt;').replace(/>/g, '&gt;');

  let selectedSeconds: number | null = 5 * 60;
  let isSubmitting = false;

  overlay.innerHTML = `
    <div class="content-container" style="max-width: 460px;">
      <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 18px;">
        ${renderBrandLogo(32)}
        <span style="font-size: 12px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: rgba(255,255,255,0.65);">Mindful Check-In</span>
      </div>

      <img src="${faviconUrl}" class="domain-logo" alt="${safeDomain} icon" style="width: 54px; height: 54px; margin-bottom: 18px;">

      <h1 class="title" style="font-size: clamp(24px, 4vw, 31px); margin-bottom: 10px;">
        How long on ${safeDomain}?
      </h1>
      <p class="subtitle" style="font-size: 15px; margin-bottom: 24px; max-width: 410px;">
        Set your intended time for this visit. This tab will close automatically when time runs out.
      </p>

      <div style="display: flex; align-items: center; gap: 8px; width: 100%; margin-bottom: 10px;">
        <button
          id="fg-ask-dec-btn"
          type="button"
          class="fg-stepper-btn"
          aria-label="Decrease by 3 minutes"
          title="Decrease by 3 minutes"
          style="height: 48px; min-width: 56px; border-radius: 12px; font-size: 14px;"
        >
          &minus;3m
        </button>

        <input
          id="fg-ask-duration-input"
          type="text"
          class="input-field"
          value="5 min"
          placeholder="e.g. 2m, 10 min, 1h"
          aria-label="Intended session duration"
          style="margin-bottom: 0; padding: 12px 16px; height: 48px; font-size: 16px; font-weight: 600; text-align: center; border-radius: 12px;"
        />

        <button
          id="fg-ask-inc-btn"
          type="button"
          class="fg-stepper-btn"
          aria-label="Increase by 5 minutes"
          title="Increase by 5 minutes"
          style="height: 48px; min-width: 56px; border-radius: 12px; font-size: 14px;"
        >
          +5m
        </button>
      </div>

      <div id="fg-ask-feedback" style="font-size: 12.5px; font-weight: 500; color: rgba(255,255,255,0.62); min-height: 20px; margin-bottom: 20px;">
        Tab closes automatically after 5 min
      </div>

      <button
        id="fg-ask-start-btn"
        type="button"
        class="btn btn-primary"
        style="padding: 16px 22px; font-size: 15px; background: #10b981; color: #052e16; font-weight: 700;"
      >
        Continue for 5 min
      </button>

      <div style="display: flex; align-items: center; justify-content: center; gap: 20px; margin-top: 16px;">
        <button
          id="fg-ask-unlimited-btn"
          type="button"
          class="btn-peek"
          style="width: auto; padding: 6px 8px; margin-top: 0; font-size: 13.5px;"
        >
          No limit for this visit
        </button>
        <span aria-hidden="true" style="color: rgba(255,255,255,0.22);">&middot;</span>
        <button
          id="fg-ask-leave-btn"
          type="button"
          class="btn-peek"
          style="width: auto; padding: 6px 8px; margin-top: 0; font-size: 13.5px;"
        >
          Leave site
        </button>
      </div>
    </div>
  `;

  bindOverlayImageFallbacks(overlay);
  root.appendChild(overlay);
  checkAndHideHost();

  const decBtn = overlay.querySelector('#fg-ask-dec-btn') as HTMLButtonElement;
  const incBtn = overlay.querySelector('#fg-ask-inc-btn') as HTMLButtonElement;
  const durationInput = overlay.querySelector('#fg-ask-duration-input') as HTMLInputElement;
  const feedbackEl = overlay.querySelector('#fg-ask-feedback') as HTMLElement;
  const startBtn = overlay.querySelector('#fg-ask-start-btn') as HTMLButtonElement;
  const unlimitedBtn = overlay.querySelector('#fg-ask-unlimited-btn') as HTMLButtonElement;
  const leaveBtn = overlay.querySelector('#fg-ask-leave-btn') as HTMLButtonElement;

  setPrimaryOverlayInput(durationInput);

  const onDomLoaded = () => {
    if (overlay.isConnected) {
      lockScroll();
      pauseAndMuteActiveMedia();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDomLoaded, { once: true });
  }

  function refreshDurationUI() {
    if (selectedSeconds !== null && selectedSeconds > 0) {
      const formatted = formatDurationSeconds(selectedSeconds);
      feedbackEl.textContent = `Tab closes automatically after ${formatted}`;
      feedbackEl.style.color = 'rgba(255,255,255,0.65)';
      startBtn.disabled = isSubmitting;
      startBtn.textContent = `Continue for ${formatted}`;
    } else {
      feedbackEl.textContent = 'Enter a duration like 2m, 10 min, or 1h';
      feedbackEl.style.color = '#f87171';
      startBtn.disabled = true;
      startBtn.textContent = 'Enter a valid duration';
    }
  }

  function stepMinutes(deltaMins: number) {
    const baseSeconds = selectedSeconds ?? 5 * 60;
    const baseMinutes = Math.round(baseSeconds / 60);
    const nextMinutes = Math.max(1, Math.min(Math.round(MAX_SECONDS / 60), baseMinutes + deltaMins));
    selectedSeconds = Math.max(MIN_SECONDS, nextMinutes * 60);
    durationInput.value = formatDurationSeconds(selectedSeconds);
    refreshDurationUI();
  }

  decBtn.addEventListener('click', () => stepMinutes(-3));
  incBtn.addEventListener('click', () => stepMinutes(5));

  durationInput.addEventListener('input', () => {
    selectedSeconds = parseDurationToSeconds(durationInput.value);
    refreshDurationUI();
  });

  durationInput.addEventListener('blur', () => {
    if (selectedSeconds !== null) {
      durationInput.value = formatDurationSeconds(selectedSeconds);
    }
  });

  function closeAndCleanup() {
    unregisterKeydown();
    setPrimaryOverlayInput(null);
    overlay.remove();
    checkAndHideHost();
    restoreTrackedMedia();
  }

  function submitDuration(payload: { durationSeconds?: number; unlimited?: boolean }) {
    if (isSubmitting) return;
    isSubmitting = true;
    startBtn.disabled = true;
    unlimitedBtn.disabled = true;

    const handleComplete = (res?: { expiresAt?: number | null; unlimited?: boolean }) => {
      closeAndCleanup();
      options.onCommitted?.({
        unlimited: Boolean(payload.unlimited || res?.unlimited),
        expiresAt:
          res?.expiresAt ??
          (payload.durationSeconds ? Date.now() + payload.durationSeconds * 1000 : null),
      });
    };

    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(
        {
          type: 'ASK_EVERYTIME_SET_LIMIT',
          domain,
          durationSeconds: payload.durationSeconds,
          unlimited: Boolean(payload.unlimited),
        },
        (res) => {
          void chrome.runtime?.lastError;
          handleComplete(res);
        }
      );
    } else {
      handleComplete();
    }
  }

  startBtn.addEventListener('click', () => {
    if (selectedSeconds === null || selectedSeconds <= 0) return;
    submitDuration({ durationSeconds: selectedSeconds });
  });

  unlimitedBtn.addEventListener('click', () => {
    submitDuration({ unlimited: true });
  });

  leaveBtn.addEventListener('click', () => {
    suppressMediaRestore = true;
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'ASK_EVERYTIME_CLOSE_TAB' }, () => {
        void chrome.runtime?.lastError;
      });
    } else {
      window.close();
    }
  });

  const unregisterKeydown = registerShadowKeydownHandler('focus-ask-everytime-overlay', (e) => {
    if (e.key === 'Enter' && root.activeElement === durationInput && selectedSeconds) {
      e.preventDefault();
      submitDuration({ durationSeconds: selectedSeconds });
    }
  });

  const cleanupObserver = new MutationObserver(() => {
    if (!root.getElementById('focus-ask-everytime-overlay')) {
      document.removeEventListener('DOMContentLoaded', onDomLoaded);
      unregisterKeydown();
      restoreTrackedMedia();
      cleanupObserver.disconnect();
    }
  });
  cleanupObserver.observe(root, { childList: true, subtree: false });

  setTimeout(() => {
    if (overlay.isConnected && document.hasFocus()) {
      durationInput.focus({ preventScroll: true });
      durationInput.select();
    }
  }, 50);
}
