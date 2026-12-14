import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showGoalPromptOverlay, hideGoalPromptOverlay } from '../overlays/goalPrompt';

if (!isOverlayBundleLoaded('goalPrompt')) {
  registerOverlaysBridge({
    showGoalPromptOverlay,
    hideGoalPromptOverlay,
  });
  markOverlayBundleLoaded('goalPrompt');
}
