import { registerOverlaysBridge } from '../bridge';
import { showChallengeGate } from '../overlays/challengeGate';
import { showManualSessionTimer } from '../overlays/manualSession';
import { setupInterruptMode, clearInterruptMode } from '../overlays/interrupt';
import { showPreBlockWarningToast } from '../overlays/banners';

registerOverlaysBridge({
  showChallengeGate,
  showManualSessionTimer,
  setupInterruptMode,
  clearInterruptMode,
  showPreBlockWarningToast,
});
