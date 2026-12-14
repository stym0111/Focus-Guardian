import { isOverlayBundleLoaded, markOverlayBundleLoaded, registerOverlaysBridge } from '../bridge';
import { showFocusInviteCard, hideFocusInviteCard } from '../overlays/focusInviteCard';

if (!isOverlayBundleLoaded('focusInvite')) {
  registerOverlaysBridge({
    showFocusInviteCard,
    hideFocusInviteCard,
  });
  markOverlayBundleLoaded('focusInvite');
}
