import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { hideAskEveryTimeOverlay, showAskEveryTimeOverlay } from '../overlays/askEveryTime';

if (!isOverlayBundleLoaded('askEveryTime')) {
  registerOverlaysBridge({
    showAskEveryTimeOverlay,
    hideAskEveryTimeOverlay,
  });
  markOverlayBundleLoaded('askEveryTime');
}
