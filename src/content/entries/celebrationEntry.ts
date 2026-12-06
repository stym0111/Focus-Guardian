import { registerOverlaysBridge } from '../bridge';
import { showCelebrationOverlay, hideCelebrationOverlay } from '../overlays/celebrationOverlay';

registerOverlaysBridge({
  showCelebrationOverlay,
  hideCelebrationOverlay,
});
