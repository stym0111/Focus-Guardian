import { registerOverlaysBridge } from '../bridge';
import { showCompletionCard, hideCompletionCard } from '../overlays/completionCard';

registerOverlaysBridge({
  showCompletionCard,
  hideCompletionCard,
});
