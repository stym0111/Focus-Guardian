import { registerOverlaysBridge } from '../bridge';
import { showBlockscreenOverlay } from '../overlays/blockscreen';
import { showWrapUpBanner } from '../overlays/banners';

registerOverlaysBridge({
  showBlockscreenOverlay,
  showWrapUpBanner,
});
