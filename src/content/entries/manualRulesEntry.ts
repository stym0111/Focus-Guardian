import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showChallengeGate } from '../overlays/challengeGate';
import { showManualSessionTimer } from '../overlays/manualSession';
import { setupInterruptMode, clearInterruptMode } from '../overlays/interrupt';
import { showPreBlockWarningToast, showAI1UnavailableToast } from '../overlays/banners';

if (!isOverlayBundleLoaded('manualRules')) {
  registerOverlaysBridge({
    showChallengeGate,
    showManualSessionTimer,
    setupInterruptMode,
    clearInterruptMode,
    showPreBlockWarningToast,
    showAI1UnavailableToast,
  });
  markOverlayBundleLoaded('manualRules');
}
