import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showCompletionCard, hideCompletionCard } from '../overlays/completionCard';

if (!isOverlayBundleLoaded('completionCard')) {
  registerOverlaysBridge({
    showCompletionCard,
    hideCompletionCard,
  });
  markOverlayBundleLoaded('completionCard');
}
