import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showCelebrationOverlay, hideCelebrationOverlay } from '../overlays/celebrationOverlay';

if (!isOverlayBundleLoaded('celebration')) {
  registerOverlaysBridge({
    showCelebrationOverlay,
    hideCelebrationOverlay,
  });
  markOverlayBundleLoaded('celebration');
}
