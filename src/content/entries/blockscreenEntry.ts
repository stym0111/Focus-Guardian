import { registerOverlaysBridge } from '../bridge';
import { showBlockscreenOverlay, updateBlockscreenReason } from '../overlays/blockscreen';
import { showWrapUpBanner } from '../overlays/banners';

registerOverlaysBridge({
  showBlockscreenOverlay,
  updateBlockscreenReason,
  showWrapUpBanner,
});
