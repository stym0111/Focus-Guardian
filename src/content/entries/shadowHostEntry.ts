import { getShadowBridge, markOverlayBundleLoaded, registerShadowBridge } from '../bridge';
import {
  getShadowRoot,
  hasExistingShadowRoot,
  hasVisibleUiMounted,
  checkAndHideHost,
  initShadowHostGuards,
  destroyShadowHost,
  lockScroll,
  unlockScroll,
  setPrimaryOverlayInput,
  registerShadowKeydownHandler,
} from '../shadowHost';

if (!getShadowBridge()) {
  initShadowHostGuards();
  registerShadowBridge({
    getShadowRoot,
    hasExistingShadowRoot,
    hasVisibleUiMounted,
    checkAndHideHost,
    initShadowHostGuards,
    destroyShadowHost,
    lockScroll,
    unlockScroll,
    setPrimaryOverlayInput,
    registerShadowKeydownHandler,
  });
}
markOverlayBundleLoaded('shadowHost');
