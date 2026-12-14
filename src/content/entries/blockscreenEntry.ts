import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showBlockscreenOverlay, updateBlockscreenReason } from '../overlays/blockscreen';
import { showWrapUpBanner } from '../overlays/banners';

if (!isOverlayBundleLoaded('blockscreen')) {
  registerOverlaysBridge({
    showBlockscreenOverlay,
    updateBlockscreenReason,
    showWrapUpBanner,
  });
  markOverlayBundleLoaded('blockscreen');
}
