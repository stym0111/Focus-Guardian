import { getShadowRoot, checkAndHideHost, lockScroll } from '../shadowHost';
import { InterruptConfig } from '../types';

let interruptTimerId: ReturnType<typeof setTimeout> | null = null;

export function setupInterruptMode(config: InterruptConfig) {
  if (interruptTimerId) return;
  const frequency = Math.max(1, config.frequencyMinutes || 1);
  const interval = frequency * 60 * 1000;
  interruptTimerId = setTimeout(() => {
    showInterruptOverlay(config.waitSeconds || 15);
    interruptTimerId = null;
    setupInterruptMode(config);
  }, interval);
}

export function clearInterruptMode() {
  if (interruptTimerId) {
    clearTimeout(interruptTimerId);
    interruptTimerId = null;
  }
}

export function showInterruptOverlay(waitSeconds: number = 15) {
  const root = getShadowRoot();
  if (root.getElementById('focus-interrupt-overlay')) return;
  lockScroll();

  const overlay = document.createElement('div');
  overlay.id = 'focus-interrupt-overlay';
  overlay.className = 'overlay';

  overlay.innerHTML = `
    <div class="content-container" style="max-width: 800px;">
      <div class="breathe-wrapper">
        <div class="breathe-circle" id="breathe-circle"></div>
        <div class="breathe-text" id="breathe-text">${chrome?.i18n?.getMessage('csPrepare') || 'Prepare'}</div>
      </div>
      <h2 class="title">${chrome?.i18n?.getMessage('csFlowInterrupted') || 'Flow Interrupted'}</h2>
      <p class="subtitle">${chrome?.i18n?.getMessage('csLookAway') || "Look away from the screen. Rest your eyes. Let's take a deep breath."}</p>
    </div>
  `;

  root.appendChild(overlay);
  
  const circle = overlay.querySelector('#breathe-circle') as HTMLElement;
  const text = overlay.querySelector('#breathe-text') as HTMLElement;
  
  // 4-7-8 Breathing logic
  let phase = 0; // 0: inhale, 1: hold, 2: exhale
  const phases = [
    { text: chrome?.i18n?.getMessage('csBreatheIn') || 'Breathe In', duration: 4000, scale: 1.5 },
    { text: chrome?.i18n?.getMessage('csHold') || 'Hold', duration: 7000, scale: 1.5 },
    { text: chrome?.i18n?.getMessage('csBreatheOut') || 'Breathe Out', duration: 8000, scale: 1 }
  ];

  let breatheTimer: any;
  const runBreathingCycle = () => {
    const currentPhase = phases[phase];
    if (!text || !circle) return;
    text.textContent = currentPhase.text;
    circle.style.transitionDuration = `${currentPhase.duration}ms`;
    circle.style.transform = `scale(${currentPhase.scale})`;
    
    breatheTimer = setTimeout(() => {
      phase = (phase + 1) % 3;
      runBreathingCycle();
    }, currentPhase.duration);
  };
  
  // Start cycle after 1s
  setTimeout(runBreathingCycle, 1000);

  let timeLeft = waitSeconds;
  
  const overallTimer = setInterval(() => {
    timeLeft--;
    if (timeLeft <= 0) {
      clearInterval(overallTimer);
      clearTimeout(breatheTimer);
      overlay.remove();
      checkAndHideHost(); 
    }
  }, 1000);
}
