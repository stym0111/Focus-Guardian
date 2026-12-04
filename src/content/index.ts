import { isDomainMatch, getDomainFromUrl } from '../lib/utils';
import { isUrlMatch } from '../lib/matcher';
import { AllowedUrlItem, InterruptConfig, OverlayType } from './types';
import { getShadowRoot, hasExistingShadowRoot, checkAndHideHost, initShadowHostGuards } from './shadowHost';
import { checkShortVideos } from './shorts';
import { showBlockscreenOverlay } from './overlays/blockscreen';
import { showChallengeGate } from './overlays/challengeGate';
import { showManualSessionTimer } from './overlays/manualSession';
import { setupInterruptMode, clearInterruptMode } from './overlays/interrupt';
import { showGoalPromptOverlay, hideGoalPromptOverlay } from './overlays/goalPrompt';
import { showFocusInviteCard, hideFocusInviteCard } from './overlays/focusInviteCard';
import { showCompletionCard, hideCompletionCard } from './overlays/completionCard';
import { showCelebrationOverlay } from './overlays/celebrationOverlay';

import { isEligibleWebUrl, normalizeGuardianUrl } from '../ai/focusDecision';

// Detect extension environment
const IS_EXTENSION = typeof chrome !== 'undefined' && 
  (!!chrome.runtime?.id || window.location.protocol === 'chrome-extension:');

// Page lifecycle & state
const pageLoadTimestamp = Date.now();
let wasPageEverAllowed = false;
let wrapUpEndTime: number | null = null;
let wrapUpIntervalId: any = null;
function normalizeTitleForCompare(raw: string): string {
  return (raw || '').replace(/^\(\d+\+?\)\s*/g, '').replace(/\s+/g, ' ').trim();
}

let lastEvaluatedUrl = typeof window !== 'undefined' ? window.location.href : '';
let lastEvaluatedUrlKey =
  typeof window !== 'undefined'
    ? normalizeGuardianUrl(window.location.href, getDomainFromUrl(window.location.href) || '')
    : '';
let lastObservedTitle = typeof document !== 'undefined' ? normalizeTitleForCompare(document.title || '') : '';
let guardianEvalTimer: ReturnType<typeof setTimeout> | null = null;
let isAIBlockedOnPage = false;

export function getDomain(): string {
  return getDomainFromUrl(window.location.href) || window.location.hostname.replace('www.', '');
}

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  const closestHidden = el.closest('[hidden], [aria-hidden="true"]');
  if (closestHidden) return false;
  return true;
}

/**
 * Lightweight context (URL, domain, title) sent first for Stage-1 AI evaluation.
 */
function extractLightweightPageContext() {
  const url = window.location.href;
  const domain = getDomain();
  const title = (document.title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return { url, domain, title };
}

/**
 * Extracts compact, high-signal visible page details (headings + truncated textContent/innerText)
 * only when AI requests additional context beyond URL and title.
 */
function extractPageContext() {
  const { url, domain, title } = extractLightweightPageContext();
  let headings = '';
  let snippet = '';
  try {
    const headingParts: string[] = [];
    const seenHeadings = new Set<string>();
    const headingSelectors = [
      'ytd-watch-metadata h1',
      '#title h1',
      'article h1',
      'main h1',
      'h1',
      'h2',
      'h3',
    ];
    for (const sel of headingSelectors) {
      const candidates = document.querySelectorAll(sel);
      for (const el of Array.from(candidates)) {
        if (!isElementVisible(el)) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt.length >= 3 && !seenHeadings.has(txt.toLowerCase())) {
          seenHeadings.add(txt.toLowerCase());
          headingParts.push(txt.slice(0, 90));
          if (headingParts.length >= 3) break;
        }
      }
      if (headingParts.length >= 3) break;
    }
    headings = headingParts.join(' | ').slice(0, 220);

    const parts: string[] = [];
    const metaDesc = (
      document.querySelector('meta[name="description"]')?.getAttribute('content') ||
      document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    if (metaDesc) {
      parts.push(metaDesc);
    }

    // Visible primary content container (skipping Polymer/SPA hidden views)
    let primaryText = '';
    const mainCandidates = document.querySelectorAll('ytd-watch-metadata, main, article, [role="main"]');
    for (const el of Array.from(mainCandidates)) {
      if (!isElementVisible(el)) continue;
      const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length >= 25) {
        primaryText = txt;
        break;
      }
    }

    if (!primaryText) {
      primaryText = (document.body?.innerText || document.body?.textContent || '').replace(/\s+/g, ' ').trim();
    }
    if (primaryText) {
      parts.push(primaryText);
    }

    const rawText = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (rawText) {
      snippet = rawText.split(' ').filter(Boolean).slice(0, 95).join(' ').slice(0, 540);
    }
  } catch {
    headings = '';
    snippet = '';
  }
  return { url, domain, title, headings, snippet };
}

function scheduleGuardianEvaluation(delayMs: number = 650, forceRecheck: boolean = false) {
  if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  const href = window.location.href;
  if (!isEligibleWebUrl(href)) {
    return;
  }
  if (guardianEvalTimer) clearTimeout(guardianEvalTimer);
  guardianEvalTimer = setTimeout(() => {
    const ctx = extractLightweightPageContext();
    if (!isEligibleWebUrl(ctx.url)) return;
    chrome.runtime.sendMessage({
      type: 'EVALUATE_TAB_GUARDIAN',
      ...ctx,
      forceRecheck,
    }, () => {
      // Ignore lastError if service worker restarted
      void chrome.runtime.lastError;
    });
  }, delayMs);
}

/**
 * Shows the non-intrusive floating 2-minute wrap-up banner at the top of the page.
 */
function showWrapUpBanner(domain: string, durationMs: number) {
  const root = getShadowRoot();
  const existingBanner = root.getElementById('focus-wrapup-banner');
  if (existingBanner) existingBanner.remove();

  wrapUpEndTime = Date.now() + durationMs;

  const banner = document.createElement('div');
  banner.id = 'focus-wrapup-banner';
  banner.className = 'wrapup-banner';

  banner.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <polyline points="12 6 12 12 16 14"></polyline>
    </svg>
    <span>Wrap-up active: <strong id="wrapup-countdown-text">2:00</strong> remaining to save your work</span>
    <button id="btn-lock-now" class="btn-lock-now">Finish & Lock Now</button>
  `;

  root.appendChild(banner);
  checkAndHideHost();

  const timerEl = banner.querySelector('#wrapup-countdown-text') as HTMLElement;
  const lockBtn = banner.querySelector('#btn-lock-now') as HTMLButtonElement;

  const finishWrapUp = () => {
    if (wrapUpIntervalId) {
      clearInterval(wrapUpIntervalId);
      wrapUpIntervalId = null;
    }
    wrapUpEndTime = null;
    banner.remove();
    checkAndHideHost();
    checkBlocking();
  };

  if (lockBtn) {
    lockBtn.addEventListener('click', finishWrapUp);
  }

  wrapUpIntervalId = setInterval(() => {
    if (!wrapUpEndTime) {
      clearInterval(wrapUpIntervalId);
      return;
    }
    const remainingMs = wrapUpEndTime - Date.now();
    if (remainingMs <= 0) {
      finishWrapUp();
    } else {
      const totalSec = Math.ceil(remainingMs / 1000);
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      if (timerEl) {
        timerEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
      }
    }
  }, 1000);
}

/**
 * Shows the subtle 4-second pre-block warning toast.
 */
function showPreBlockWarningToast(domain: string, secondsLeft: number) {
  const root = getShadowRoot();
  if (root.getElementById('focus-preblock-toast')) return;

  const toast = document.createElement('div');
  toast.id = 'focus-preblock-toast';
  toast.className = 'preblock-toast';

  const timeText = secondsLeft < 60 ? `${secondsLeft} seconds` : '1 minute';

  toast.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;">
      <circle cx="12" cy="12" r="10"></circle>
      <polyline points="12 6 12 12 16 14"></polyline>
    </svg>
    <div>
      <div style="font-weight: 600; color: #fff;">${chrome?.i18n?.getMessage('csTimeWarning') || 'Time Warning'}</div>
      <div style="color: #d4d4d8; font-size: 13px;">${timeText} left on ${domain}. Wrap up and save.</div>
    </div>
  `;

  root.appendChild(toast);
  checkAndHideHost();

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => {
      toast.remove();
      checkAndHideHost();
    }, 400);
  }, 4200);
}

/**
 * Main evaluation function.
 * Evaluates whether current page should be blocked, limited, challenged, or allowed.
 */
export async function checkBlocking() {
  if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.storage) return;

  const currentUrl = window.location.href;
  const domain = getDomain();

  // Skip browser internal schemes
  if (currentUrl.startsWith('chrome://') || currentUrl.startsWith('chrome-extension://') || currentUrl.startsWith('about:')) {
    return;
  }

  // 1. Short videos interceptor (YouTube Shorts, IG Reels, etc.)
  checkShortVideos(IS_EXTENSION, wrapUpEndTime);

  // If 2-minute wrap-up is currently active, bypass overlay to let user save work
  if (wrapUpEndTime && Date.now() < wrapUpEndTime) {
    const root = hasExistingShadowRoot();
    if (root) {
      const bOverlay = root.getElementById('focus-blockscreen-overlay');
      if (bOverlay) bOverlay.remove();
      checkAndHideHost();
    }
    return;
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const wrapUpStorageKey = `wrapup_used_${domain}_${todayStr}`;

  chrome.storage.local.get([
    'blockedByOverlay', 
    'blockedByGentleNudge',
    'rules', 
    'isFocusModeActive', 
    'isBlockAllExceptEnabled', 
    'focusAllowedSites',
    'cooldowns',
    'temporaryUnblocks',
    'sessionStarts',
    'focusSession',
    `manual_session_${domain}`,
    wrapUpStorageKey
  ], async (result) => {
    const blockedByOverlay = (result.blockedByOverlay as string[]) || [];
    const rules = (result.rules as any[]) || [];
    const isFocusActive = Boolean(result.isFocusModeActive);
    const isStrictFocus = Boolean(result.isBlockAllExceptEnabled);
    const allowedSites = (result.focusAllowedSites as string[]) || [];
    const cooldowns = (result.cooldowns as { [d: string]: number }) || {};
    const temporaryUnblocks = (result.temporaryUnblocks as { [d: string]: number }) || {};
    const sessionStarts = (result.sessionStarts as { [d: string]: number }) || {};
    const manualSessionDuration = result[`manual_session_${domain}`] as number | undefined;
    const isWrapUpAlreadyUsedToday = Boolean(result[wrapUpStorageKey]);

    // Fast-Bailout Check:
    const activeRulesForDomain = rules.filter(r => r.isEnabled && r.websites && r.websites.some((w: string) => isDomainMatch(w, domain)));
    const isDomainInOverlay = blockedByOverlay.some(d => isDomainMatch(d, domain));
    const isFocusCandidate = isFocusActive && isStrictFocus;

    if (!isFocusCandidate && !isDomainInOverlay && activeRulesForDomain.length === 0) {
      // Domain is not targeted by any active manual rule; preserve Guardian AI blockscreen if active
      wasPageEverAllowed = true;
      clearInterruptMode();
      if (!isAIBlockedOnPage) {
        const root = hasExistingShadowRoot();
        if (root) {
          const bOverlay = root.getElementById('focus-blockscreen-overlay');
          const cGate = root.getElementById('focus-challenge-gate');
          const sTimer = root.getElementById('focus-session-timer');
          if (bOverlay) bOverlay.remove();
          if (cGate) cGate.remove();
          if (sTimer) sTimer.remove();
          checkAndHideHost();
        }
      }
      return;
    }

    // Check exceptions
    const allowedUrls: AllowedUrlItem[] = [];
    const isUrlExcepted = rules.some((r: any) => 
      r.isEnabled && 
      r.websites &&
      r.websites.some((w: string) => isDomainMatch(w, domain)) && 
      r.exceptions && 
      Object.keys(r.exceptions).some(domainKey => {
        if (isDomainMatch(domainKey, domain)) {
          r.exceptions[domainKey].forEach((e: string) => {
            let name = "";
            let urlStr = e;
            const match = e.match(/^(.*?)\s*\((.*?)\)$/);
            if (match) {
              urlStr = match[1].trim();
              name = match[2].trim();
            }
            const cleanUrl = urlStr.replace(/\*/g, '');
            allowedUrls.push({ url: cleanUrl, name: name || cleanUrl });
          });
          return r.exceptions[domainKey].some((e: string) => {
            let eUrl = e;
            const match = e.match(/^(.*?)\s*\((.*?)\)$/);
            if (match) eUrl = match[1].trim();
            return isUrlMatch(eUrl, currentUrl);
          });
        }
        return false;
      })
    );

    if (isUrlExcepted) {
      wasPageEverAllowed = true;
      clearInterruptMode();
      if (!isAIBlockedOnPage) {
        const root = hasExistingShadowRoot();
        if (root) {
          const bOverlay = root.getElementById('focus-blockscreen-overlay');
          if (bOverlay) bOverlay.remove();
          checkAndHideHost();
        }
      }
      return;
    }

    // Check password unlocked state
    chrome.runtime.sendMessage({ type: 'CHECK_PASSWORD_UNLOCKED', host: window.location.hostname }, (resp) => {
      if (!chrome.runtime.lastError && resp && resp.unlocked) {
        wasPageEverAllowed = true;
        clearInterruptMode();
        if (!isAIBlockedOnPage) {
          const root = hasExistingShadowRoot();
          if (root) {
            const bOverlay = root.getElementById('focus-blockscreen-overlay');
            if (bOverlay) bOverlay.remove();
            checkAndHideHost();
          }
        }
        return;
      }

      // Proceed with overlay checks
      let needsOverlay = false;
      let overlayMessage = "";
      let overlayType: OverlayType = 'rule';
      let overlayRuleName = "";
      let interruptConfig: InterruptConfig | null = null;

      // 0. Check Focus Mode (Strict)
      if (isFocusActive && isStrictFocus) {
        const isAllowed = allowedSites.some(s => isDomainMatch(s, domain));
        if (!isAllowed) {
          needsOverlay = true;
          overlayMessage = chrome?.i18n?.getMessage('csDeepWorkActive') || 'Deep Work mode is active. This site is not on your allowed list.';
          overlayType = 'focus';
        }
      }

      // 1. Check Standard Rules / Cooldowns
      if (!needsOverlay) {
        if (activeRulesForDomain.length > 0) {
          overlayRuleName = activeRulesForDomain[0].name;
        }

        if (blockedByOverlay.some(d => isDomainMatch(d, domain))) {
          needsOverlay = true;
          const matchedDomain = blockedByOverlay.find(d => isDomainMatch(d, domain)) || domain;
          const cooldownKey = Object.keys(cooldowns).find(c => isDomainMatch(matchedDomain, c) || isDomainMatch(c, domain));
          const isCooldown = cooldownKey && cooldowns[cooldownKey] > Date.now();
          overlayMessage = isCooldown 
            ? (chrome?.i18n?.getMessage('csSiteForcedCooldown') || 'This site is on a forced cooldown.') 
            : (chrome?.i18n?.getMessage('csSiteBlockedRules') || 'This site is currently blocked by your focus rules.');
          overlayType = isCooldown ? 'cooldown' : 'rule';
        }
      }

      // 2. Check Specific Methods
      if (!needsOverlay) {
        for (const rule of activeRulesForDomain) {
          if (rule.methods?.interruptMode) {
            interruptConfig = rule.methods.interruptMode;
          }

          if (rule.methods?.challengeGate) {
            const isTemporarilyUnblocked = temporaryUnblocks[domain] && temporaryUnblocks[domain] > Date.now();
            if (!isTemporarilyUnblocked) {
              showChallengeGate(domain);
              needsOverlay = true;
              break;
            }
          }

          if (rule.methods?.manualSessionTimer) {
            const sessionStart = sessionStarts[domain];
            const hasActiveManualSession = sessionStart && manualSessionDuration && (Date.now() - sessionStart < manualSessionDuration * 1000);
            
            if (!hasActiveManualSession) {
              showManualSessionTimer(domain);
              needsOverlay = true;
              break;
            }
          }
        }
      }

      // Record whether page was allowed
      if (!needsOverlay) {
        wasPageEverAllowed = true;
      }

      // Render primary blockscreen overlay
      if (needsOverlay && overlayMessage) {
        const passwordRule = activeRulesForDomain.find(r => r.behavior?.password === true && r.behavior?.passwordValue);
        const activePasswordValue = passwordRule ? passwordRule.behavior?.passwordValue : '';

        // Differentiate Fresh Tab vs In-Flight:
        // A wrap-up is permitted ONLY if user was already working on this page (wasPageEverAllowed or on page > 15s)
        // AND wrap-up has not been used yet today for this domain.
        const isInFlightSession = wasPageEverAllowed || (Date.now() - pageLoadTimestamp >= 15000);
        const canWrapUp = isInFlightSession && !isWrapUpAlreadyUsedToday;

        showBlockscreenOverlay(
          domain, 
          overlayMessage, 
          overlayType, 
          overlayRuleName, 
          allowedUrls, 
          activePasswordValue,
          canWrapUp,
          (wrapUpDurationMs) => {
            chrome.storage.local.set({ [wrapUpStorageKey]: true }, () => {
              showWrapUpBanner(domain, wrapUpDurationMs);
            });
          }
        );
      }

      // Manage Interrupt Timer globally
      if (interruptConfig) {
        setupInterruptMode(interruptConfig);
      } else {
        clearInterruptMode();
      }

      // Safe cleanup if no manual overlay required (preserve active AI1 blockscreen)
      if (!needsOverlay && !isAIBlockedOnPage) {
        const root = hasExistingShadowRoot();
        if (root) {
          const bOverlay = root.getElementById('focus-blockscreen-overlay');
          const cGate = root.getElementById('focus-challenge-gate');
          const sTimer = root.getElementById('focus-session-timer');
          if (bOverlay) bOverlay.remove();
          if (cGate) cGate.remove();
          if (sTimer) sTimer.remove();
          checkAndHideHost();
        }
      }
    });
  });
}

// ==========================================
// INITIALIZATION & EVENT-DRIVEN NAVIGATION
// ==========================================

function clearAIBlockOverlay() {
  const wasAIBlocked = isAIBlockedOnPage;
  isAIBlockedOnPage = false;
  const root = hasExistingShadowRoot();
  if (root) {
    root.querySelectorAll('#focus-blockscreen-overlay').forEach((el) => {
      const overlayType = (el as HTMLElement).dataset?.overlayType;
      if (wasAIBlocked || overlayType === 'ai-block' || overlayType === 'ai-justify') {
        el.remove();
      }
    });
    checkAndHideHost();
  }
}

if (IS_EXTENSION) {
  initShadowHostGuards();
  checkBlocking();
  startPersistenceObserver();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scheduleGuardianEvaluation(450), { once: true });
  } else {
    scheduleGuardianEvaluation(450);
  }

  // 1. Listen for background push notifications (webNavigation, tabs.onUpdated, pre-block warnings, Guardian AI)
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === 'URL_CHANGED') {
      const nextUrlKey = normalizeGuardianUrl(window.location.href, getDomain());
      if (nextUrlKey !== lastEvaluatedUrlKey) {
        lastEvaluatedUrlKey = nextUrlKey;
        lastEvaluatedUrl = window.location.href;
        lastObservedTitle = normalizeTitleForCompare(document.title || '');
        isAIBlockedOnPage = false;
        checkBlocking();
        scheduleGuardianEvaluation(650);
      } else {
        checkBlocking();
      }
    } else if (message && message.type === 'PRE_BLOCK_WARNING' && message.domain) {
      showPreBlockWarningToast(message.domain, message.secondsLeft);
    } else if (message && message.type === 'GUARDIAN_SHOW_FOCUS_INVITE') {
      if (!isEligibleWebUrl(window.location.href)) return;
      showFocusInviteCard({
        defaultStrictMode: Boolean(message.defaultStrictMode),
      });
    } else if (message && message.type === 'GUARDIAN_HIDE_FOCUS_INVITE') {
      hideFocusInviteCard();
    } else if (message && message.type === 'GUARDIAN_SHOW_GOAL_PROMPT') {
      if (!isEligibleWebUrl(window.location.href)) return;
      hideFocusInviteCard();
      showGoalPromptOverlay({
        reasonText: message.reasonText,
        defaultStrictMode: Boolean(message.defaultStrictMode),
      });
    } else if (message && message.type === 'GUARDIAN_HIDE_GOAL_PROMPT') {
      hideGoalPromptOverlay();
    } else if (message && message.type === 'GUARDIAN_SHOW_COMPLETION_CARD' && message.pending) {
      if (!isEligibleWebUrl(window.location.href)) return;
      hideFocusInviteCard();
      hideGoalPromptOverlay();
      clearAIBlockOverlay();
      showCompletionCard({ pending: message.pending });
    } else if (message && message.type === 'GUARDIAN_HIDE_COMPLETION_CARD') {
      hideCompletionCard();
    } else if (message && message.type === 'GUARDIAN_SHOW_CELEBRATION' && message.stats) {
      if (!isEligibleWebUrl(window.location.href)) return;
      hideCompletionCard();
      hideFocusInviteCard();
      hideGoalPromptOverlay();
      showCelebrationOverlay(message.stats, {
        defaultStrictMode: Boolean(message.defaultStrictMode),
      });
    } else if (message && message.type === 'GUARDIAN_SHOW_BLOCK') {
      // Navigation race guard: discard stale block for an older URL
      if (message.targetUrl) {
        const currentKey = normalizeGuardianUrl(window.location.href, getDomain());
        const targetKey = normalizeGuardianUrl(message.targetUrl, getDomainFromUrl(message.targetUrl) || '');
        if (currentKey !== targetKey) {
          return;
        }
      }

      hideFocusInviteCard();
      hideGoalPromptOverlay();
      hideCompletionCard();
      isAIBlockedOnPage = true;
      const ctx = extractPageContext();
      const verdict = message.verdict === 2 ? 2 : 3;
      const overlayType = verdict === 2 ? 'ai-justify' : 'ai-block';
      const defaultMsg =
        verdict === 2
          ? 'Guardian AI needs a quick justification before allowing this page during your focus session.'
          : 'Guardian AI paused this page because it appears unrelated to your current focus goal.';
      const resolvedReason = message.reason || defaultMsg;
      const strictMode = Boolean(message.strictMode);

      showBlockscreenOverlay(
        ctx.domain,
        resolvedReason,
        overlayType,
        'Focus Guardian AI',
        [],
        '',
        false,
        undefined,
        {
          goal: message.goal || '',
          strictMode,
          autoTriggered: Boolean(message.autoTriggered),
          onAppeal: () => {
            chrome.runtime.sendMessage({
              type: 'OPEN_GUARDIAN_APPEAL',
              url: ctx.url,
              domain: ctx.domain,
              title: ctx.title,
              snippet: ctx.snippet,
              verdict,
              reason: resolvedReason,
            });
          },
          onMistake: () => {
            clearAIBlockOverlay();
            chrome.runtime.sendMessage({
              type: 'GUARDIAN_OVERRIDE_VERDICT',
              domain: ctx.domain,
              url: ctx.url,
              allow: true,
              reason: 'User marked block as a mistake',
            }, () => {
              void chrome.runtime?.lastError;
            });
          },
        }
      );
    } else if (message && message.type === 'GUARDIAN_CLEAR_BLOCK') {
      clearAIBlockOverlay();
    } else if (message && message.type === 'GUARDIAN_REQUEST_DETAILS') {
      sendResponse(extractPageContext());
      return true;
    } else if (message && message.type === 'GUARDIAN_REQUEST_CONTEXT') {
      sendResponse(message.includeDetails ? extractPageContext() : extractLightweightPageContext());
      return true;
    }
  });

  // 2. Event-driven SPA URL & meaningful title change listeners
  const onUrlChange = () => {
    const nextUrlKey = normalizeGuardianUrl(window.location.href, getDomain());
    if (nextUrlKey !== lastEvaluatedUrlKey) {
      lastEvaluatedUrlKey = nextUrlKey;
      lastEvaluatedUrl = window.location.href;
      lastObservedTitle = normalizeTitleForCompare(document.title || '');
      isAIBlockedOnPage = false;
      checkBlocking();
      scheduleGuardianEvaluation(750);
    }
  };

  window.addEventListener('popstate', onUrlChange);
  window.addEventListener('hashchange', onUrlChange);

  // Observe meaningful SPA title updates (e.g. YouTube/SPA views changing title after navigation)
  let titleDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  const attachTitleObserver = () => {
    const titleEl = document.querySelector('title');
    if (!titleEl) return;
    const titleObserver = new MutationObserver(() => {
      const nextTitle = normalizeTitleForCompare(document.title || '');
      if (nextTitle && nextTitle !== lastObservedTitle) {
        lastObservedTitle = nextTitle;
        if (titleDebounceTimer) clearTimeout(titleDebounceTimer);
        titleDebounceTimer = setTimeout(() => {
          scheduleGuardianEvaluation(850);
        }, 500);
      }
    });
    titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachTitleObserver, { once: true });
  } else {
    attachTitleObserver();
  }

  // Hook History API pushState and replaceState for instant zero-overhead SPA detection
  try {
    const originalPushState = history.pushState;
    history.pushState = function(...args) {
      originalPushState.apply(this, args);
      onUrlChange();
    };

    const originalReplaceState = history.replaceState;
    history.replaceState = function(...args) {
      originalReplaceState.apply(this, args);
      onUrlChange();
    };
  } catch (e) {
    // Fallback if History API is sealed
  }

  // 3. Storage update listener
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.guardianSession) {
      const nextSession = changes.guardianSession.newValue as any;
      const isOnBreak = Boolean(nextSession?.breakUntil && nextSession.breakUntil > Date.now());
      if (!nextSession?.isActive || isOnBreak) {
        clearAIBlockOverlay();
      }
      if (isOnBreak || nextSession?.isActive) {
        hideFocusInviteCard();
        hideGoalPromptOverlay();
        hideCompletionCard();
      }
    }
    if (changes.focusSession) {
      const nextFocus = changes.focusSession.newValue as any;
      if (nextFocus?.isActive) {
        hideFocusInviteCard();
        hideGoalPromptOverlay();
        hideCompletionCard();
        if (nextFocus.isBreak) {
          clearAIBlockOverlay();
        }
      }
    }
    if (changes.guardianCompletedPending && !changes.guardianCompletedPending.newValue) {
      hideCompletionCard();
    }
    if (changes.guardianVerdicts) {
      const nextVerdicts = changes.guardianVerdicts.newValue as Record<string, Record<string, any>> | undefined;
      if (nextVerdicts && typeof nextVerdicts === 'object') {
        const currentDomain = getDomain();
        const currentUrlKey = normalizeGuardianUrl(window.location.href, currentDomain);
        const now = Date.now();
        const hasAllowOverride = Object.values(nextVerdicts).some((sessionMap) =>
          sessionMap &&
          typeof sessionMap === 'object' &&
          Object.values(sessionMap).some((rec: any) => {
            if (!rec || rec.source !== 'override' || rec.verdict !== 0) return false;
            if (rec.expiresAt && rec.expiresAt <= now) return false;
            return (
              (rec.domain && isDomainMatch(rec.domain, currentDomain)) ||
              rec.urlKey === currentUrlKey
            );
          })
        );
        if (hasAllowOverride) {
          clearAIBlockOverlay();
        }
      }
    }
    if (
      changes.blockedByOverlay || changes.blockedByGentleNudge || changes.rules || changes.isFocusModeActive || 
      changes.isBlockAllExceptEnabled || changes.focusAllowedSites || 
      changes.temporaryUnblocks || changes.sessionStarts || changes.focusSession
    ) {
      checkBlocking();
    }
  });
}

/**
 * Lightweight observer ONLY on document.documentElement direct children.
 * Re-attaches shadow host if a site-wide client-side render blows away document children.
 * Note: subtree is FALSE to eliminate CPU waste!
 */
function startPersistenceObserver() {
  let persistenceCheckTimer: ReturnType<typeof setTimeout> | null = null;

  const observer = new MutationObserver(() => {
    const root = hasExistingShadowRoot();
    if (root && !document.documentElement.contains(root.host)) {
      if (persistenceCheckTimer) clearTimeout(persistenceCheckTimer);
      persistenceCheckTimer = setTimeout(() => {
        const currentRoot = hasExistingShadowRoot();
        if (currentRoot && !document.documentElement.contains(currentRoot.host)) {
          document.documentElement.appendChild(currentRoot.host);
          checkAndHideHost();
        }
        checkBlocking();
      }, 300);
    }
  });

  observer.observe(document.documentElement, { 
    childList: true, 
    subtree: false 
  });
}
