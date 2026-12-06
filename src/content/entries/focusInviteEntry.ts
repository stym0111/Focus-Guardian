import { registerOverlaysBridge } from '../bridge';
import { showFocusInviteCard, hideFocusInviteCard } from '../overlays/focusInviteCard';

registerOverlaysBridge({
  showFocusInviteCard,
  hideFocusInviteCard,
});
