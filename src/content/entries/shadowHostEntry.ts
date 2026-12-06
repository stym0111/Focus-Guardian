import { getShadowBridge, registerShadowBridge } from '../bridge';
import {
  getShadowRoot,
  hasExistingShadowRoot,
  checkAndHideHost,
  initShadowHostGuards,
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
    checkAndHideHost,
    initShadowHostGuards,
    lockScroll,
    unlockScroll,
    setPrimaryOverlayInput,
    registerShadowKeydownHandler,
  });
}
