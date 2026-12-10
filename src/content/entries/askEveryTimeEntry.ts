import { registerOverlaysBridge } from '../bridge';
import { hideAskEveryTimeOverlay, showAskEveryTimeOverlay } from '../overlays/askEveryTime';

registerOverlaysBridge({
  showAskEveryTimeOverlay,
  hideAskEveryTimeOverlay,
});
