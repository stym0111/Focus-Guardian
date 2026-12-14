import confetti from 'canvas-confetti';
import {
  checkAndHideHost,
  getShadowRoot,
  hasExistingShadowRoot,
  lockScroll,
  openGoalPromptLazily,
  registerShadowKeydownHandler,
} from '../bridge';
import type { GuardianCelebrationStats } from '../../types';
import { CLOSE_CROSS_SVG, bindOverlayImageFallbacks, escapeHtml, renderBrandLogo } from './brandLogo';

function launchFireworksConfetti(canvas: HTMLCanvasElement): () => void {
  const myConfetti = confetti.create(canvas, { resize: true, useWorker: false });
  const duration = 4800;
  const animationEnd = Date.now() + duration;
  const defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 2147483647 };

  const randomInRange = (min: number, max: number) => Math.random() * (max - min) + min;

  const fireBurst = () => {
    const timeLeft = animationEnd - Date.now();
    if (timeLeft <= 0) return false;
    const particleCount = Math.max(12, Math.round(50 * (timeLeft / duration)));
    try {
      void myConfetti({
        ...defaults,
        particleCount,
        origin: { x: randomInRange(0.1, 0.3), y: Math.random() - 0.2 },
      });
      void myConfetti({
        ...defaults,
        particleCount,
        origin: { x: randomInRange(0.7, 0.9), y: Math.random() - 0.2 },
      });
    } catch {
      return false;
    }
    return true;
  };

  fireBurst();
  const intervalId = setInterval(() => {
    if (!fireBurst()) {
      clearInterval(intervalId);
    }
  }, 250);

  return () => {
    clearInterval(intervalId);
    try {
      myConfetti.reset();
    } catch {
      // Ignore canvas reset errors
    }
  };
}

/**
 * Center-of-screen celebration overlay with canvas-confetti Fireworks effect,
 * showing the completed goal, duration, streak, and sessions completed today.
 */
export function showCelebrationOverlay(
  stats: GuardianCelebrationStats,
  options?: { defaultStrictMode?: boolean }
) {
  const root = getShadowRoot();
  const existing = root.getElementById('focus-celebration-overlay');
  if (existing) existing.remove();

  const existingCompletion = root.getElementById('focus-completion-card');
  if (existingCompletion) existingCompletion.remove();

  lockScroll();

  const overlay = document.createElement('div');
  overlay.id = 'focus-celebration-overlay';
  overlay.className = 'overlay';
  overlay.style.background = 'rgba(10, 11, 15, 0.72)';

  const streakLabel = `${stats.streakDays} ${stats.streakDays === 1 ? 'day' : 'days'}`;
  const durationLabel = `${stats.durationMinutes} min`;
  const todayLabel = `${stats.sessionsToday}`;

  overlay.innerHTML = `
    <canvas
      id="fg-confetti-canvas"
      style="position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:25;"
    ></canvas>

    <button id="fg-celebration-close" type="button" class="fg-overlay-close-btn" aria-label="Close">
      ${CLOSE_CROSS_SVG}
    </button>

    <div class="fg-celebration-card">
      <div style="display:flex;justify-content:center;margin-bottom:16px;">
        ${renderBrandLogo(48)}
      </div>

      <div style="display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:9999px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.3);color:#6ee7b7;font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;margin-bottom:14px;">
        Focus Goal Completed
      </div>

      <h1 class="title" style="font-size:clamp(26px,4vw,34px);margin-bottom:10px;text-align:center;">
        Great job!
      </h1>
      <p style="font-size:16px;color:rgba(255,255,255,0.88);font-weight:600;margin:0 0 6px 0;word-break:break-word;">
        "${escapeHtml(stats.goal || 'Focus Session')}"
      </p>
      <p style="font-size:13px;color:rgba(255,255,255,0.58);margin:0;">
        You focused for ${stats.totalMinutesToday} min across ${stats.sessionsToday} ${stats.sessionsToday === 1 ? 'session' : 'sessions'} today.
      </p>

      <div class="fg-stats-grid">
        <div class="fg-stat-box">
          <div class="fg-stat-val" style="color:#6ee7b7;">${durationLabel}</div>
          <div class="fg-stat-lbl">Duration</div>
        </div>
        <div class="fg-stat-box">
          <div class="fg-stat-val" style="color:#fbbf24;">${streakLabel}</div>
          <div class="fg-stat-lbl">Streak</div>
        </div>
        <div class="fg-stat-box">
          <div class="fg-stat-val" style="color:#93c5fd;">${todayLabel}</div>
          <div class="fg-stat-lbl">Today</div>
        </div>
      </div>

      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button id="fg-celebration-another" type="button" class="fg-btn-sm fg-btn-muted" style="padding:14px 16px;font-size:14px;">
          New Session
        </button>
        <button id="fg-celebration-done" type="button" class="fg-btn-sm fg-btn-emerald" style="padding:14px 18px;font-size:14px;flex:1.4;">
          Done
        </button>
      </div>
    </div>
  `;

  bindOverlayImageFallbacks(overlay);
  root.appendChild(overlay);
  checkAndHideHost();

  const canvas = overlay.querySelector('#fg-confetti-canvas') as HTMLCanvasElement;
  const stopConfetti = canvas ? launchFireworksConfetti(canvas) : () => {};

  const closeOverlay = () => {
    cleanupObserver.disconnect();
    stopConfetti();
    unregisterKeydown();
    overlay.remove();
    checkAndHideHost();
  };

  const unregisterKeydown = registerShadowKeydownHandler('focus-celebration-overlay', (e) => {
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault();
      closeOverlay();
    }
  });

  const cleanupObserver = new MutationObserver(() => {
    if (!root.getElementById('focus-celebration-overlay')) {
      stopConfetti();
      unregisterKeydown();
      cleanupObserver.disconnect();
    }
  });
  cleanupObserver.observe(root, { childList: true, subtree: false });

  overlay.querySelector('#fg-celebration-close')?.addEventListener('click', closeOverlay);
  overlay.querySelector('#fg-celebration-done')?.addEventListener('click', closeOverlay);
  overlay.querySelector('#fg-celebration-another')?.addEventListener('click', () => {
    closeOverlay();
    openGoalPromptLazily(Boolean(options?.defaultStrictMode));
  });
}

export function hideCelebrationOverlay() {
  const root = hasExistingShadowRoot();
  if (!root) return;
  const existing = root.getElementById('focus-celebration-overlay');
  if (existing) {
    existing.remove();
    checkAndHideHost();
  }
}
