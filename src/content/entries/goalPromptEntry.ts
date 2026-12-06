import { registerOverlaysBridge } from '../bridge';
import { showGoalPromptOverlay, hideGoalPromptOverlay } from '../overlays/goalPrompt';

registerOverlaysBridge({
  showGoalPromptOverlay,
  hideGoalPromptOverlay,
});
