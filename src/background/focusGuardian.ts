import { ALARMS, SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../constants';
import { getDomainFromUrl, isDomainMatch } from '../lib/utils';
import { isUrlMatch } from '../lib/matcher';
import { dbService } from '../services/db';
import type { OverlayBundleName } from '../content/bridge';
import {
  computeContentFingerprint,
  computeTitleFingerprint,
  evaluateFocusDecision,
  evaluateLocalFastPath,
  isEligibleWebUrl,
  normalizeGuardianUrl,
  prewarmFocusDecisionModel,
  type AIGenerateFn,
} from '../ai/focusDecision';
import { normalizeCloudModel, normalizeInferencePreference } from '../ai/config';
import { AIServiceError, type OnDeviceStatus } from '../ai/types';
import { guardianAIService } from '../ai/guardian/service';
import {
  lookupCachedDecision,
  storeCachedDecision,
  type SessionVerdictsMap,
} from './decisionCache';
import type {
  FocusHistory,
  FocusSession,
  GuardianAppealContext,
  GuardianCelebrationStats,
  GuardianCompletedPending,
  GuardianDecisionRecord,
  GuardianGoalSession,
  GuardianVerdictCode,
} from '../types';

export const GUARDIAN_RECHECK_PREFIX = 'guardian-recheck::';
export const PERIODIC_CHECK_MINUTES = 18;
export const WAIT_AND_WATCH_MINUTES = 2;
export const AI1_RETRY_DELAY_MS = 5000;
export const AI1_MAX_RETRIES_PER_EVAL = 2;
export const AI1_CONTINUOUS_FAILURE_THRESHOLD = 3;

export interface TabContextPayload {
  url: string;
  domain?: string;
  title?: string;
  headings?: string;
  snippet?: string;
  isDocumentLoading?: boolean;
}

interface TabEvalState {
  seq: number;
  urlKey: string;
}

interface TabRetryState {
  urlKey: string;
  sessionId: string;
  attempt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveTabEval {
  seq: number;
  sessionId: string;
  urlKey: string;
  fingerprintKey: string;
  controller: AbortController;
  pendingFollowUp: {
    ctx: TabContextPayload;
    forceRecheck: boolean;
    options?: EvaluateTabOptions;
  } | null;
}

const tabEvalState = new Map<number, TabEvalState>();
const tabRetryState = new Map<number, TabRetryState>();
const activeTabEvals = new Map<number, ActiveTabEval>();
const tabConfirmedBlockUrlKey = new Map<number, string>();
const pendingWaitRecheckTabs = new Map<number, { sessionId: string; urlKey: string }>();
let consecutiveAI1Failures = 0;
let notifiedAI1FailureSessionId: string | null = null;
let startSessionPromise: Promise<GuardianGoalSession> | null = null;
let completeSessionPromise: Promise<GuardianCompletedPending | null> | null = null;
let fallbackSessionPromptDismissed = false;
let activeCardOwnerTabId: number | null = null;

const OVERLAY_BUNDLE_FILES: Record<OverlayBundleName, string> = {
  shadowHost: 'overlays/shadowHost.js',
  focusInvite: 'overlays/focusInvite.js',
  goalPrompt: 'overlays/goalPrompt.js',
  completionCard: 'overlays/completionCard.js',
  celebration: 'overlays/celebration.js',
  blockscreen: 'overlays/blockscreen.js',
  manualRules: 'overlays/manualRules.js',
  askEveryTime: 'overlays/askEveryTime.js',
};

let lastRecordedHealthKey = '';

async function recordAIRuntimeHealth(health: {
  status: 'ok' | 'fail_open' | 'fallback';
  source?: 'on_device' | 'in_cloud';
  reason?: string;
  errorCode?: string;
  onDeviceStatus?: OnDeviceStatus;
}): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session?.set) return;
  const key = `${health.status}::${health.source || ''}::${health.errorCode || ''}::${health.onDeviceStatus || ''}::${health.reason || ''}`;
  if (health.status === 'ok' && lastRecordedHealthKey === key) return;
  lastRecordedHealthKey = key;
  try {
    await chrome.storage.session.set({
      [SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH]: {
        ...health,
        updatedAt: Date.now(),
      },
    });
  } catch {
    // Ignore session storage errors
  }
}

function nextTabSeq(tabId: number, urlKey: string): number {
  const prev = tabEvalState.get(tabId)?.seq || 0;
  const next = prev + 1;
  tabEvalState.set(tabId, { seq: next, urlKey });
  return next;
}

function clearTabRetryState(tabId: number) {
  const existing = tabRetryState.get(tabId);
  if (existing) {
    clearTimeout(existing.timer);
    tabRetryState.delete(tabId);
  }
}

function clearAllTabRetryTimers() {
  for (const entry of tabRetryState.values()) {
    clearTimeout(entry.timer);
  }
  tabRetryState.clear();
}

function abortActiveTabEval(tabId: number) {
  const active = activeTabEvals.get(tabId);
  if (active) {
    active.pendingFollowUp = null;
    try {
      active.controller.abort();
    } catch {
      // Ignore abort errors
    }
    activeTabEvals.delete(tabId);
  }
}

function resetAI1FailureTracking(clearSessionFlag: boolean = false) {
  clearAllTabRetryTimers();
  consecutiveAI1Failures = 0;
  if (clearSessionFlag) {
    notifiedAI1FailureSessionId = null;
    lastRecordedHealthKey = '';
    tabConfirmedBlockUrlKey.clear();
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.remove) {
      void chrome.storage.session
        .remove([
          SESSION_STORAGE_KEYS.AI1_OUTAGE_NOTIFIED_SESSION,
          SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH,
        ])
        .catch(() => {});
    }
  }
}

export function resetGuardianRuntimeStateForTests() {
  tabEvalState.clear();
  clearAllTabRetryTimers();
  for (const active of activeTabEvals.values()) {
    active.pendingFollowUp = null;
    try {
      active.controller.abort();
    } catch {
      // Ignore abort errors
    }
  }
  activeTabEvals.clear();
  tabConfirmedBlockUrlKey.clear();
  pendingWaitRecheckTabs.clear();
  consecutiveAI1Failures = 0;
  notifiedAI1FailureSessionId = null;
  lastRecordedHealthKey = '';
  startSessionPromise = null;
  completeSessionPromise = null;
  fallbackSessionPromptDismissed = false;
  activeCardOwnerTabId = null;
}

async function getActiveCardOwnerTabId(): Promise<number | null> {
  if (activeCardOwnerTabId !== null) return activeCardOwnerTabId;
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
    try {
      const res = await chrome.storage.session.get([SESSION_STORAGE_KEYS.GUARDIAN_ACTIVE_CARD_TAB_ID]);
      const stored = res?.[SESSION_STORAGE_KEYS.GUARDIAN_ACTIVE_CARD_TAB_ID];
      if (typeof stored === 'number') {
        activeCardOwnerTabId = stored;
      }
    } catch {
      // Ignore session storage errors
    }
  }
  return activeCardOwnerTabId;
}

async function setActiveCardOwnerTabId(tabId: number | null): Promise<void> {
  activeCardOwnerTabId = tabId;
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
    try {
      await chrome.storage.session.set({
        [SESSION_STORAGE_KEYS.GUARDIAN_ACTIVE_CARD_TAB_ID]: tabId,
      });
    } catch {
      // Ignore session storage errors
    }
  }
}

const pendingContentInjections = new Map<
  number,
  Promise<{ ready: boolean; loadedBundles: OverlayBundleName[] }>
>();

function isWebstoreUrl(urlStr?: string | null): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'chromewebstore.google.com' ||
      (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))
    );
  } catch {
    return false;
  }
}

function pingContentScript(
  tabId: number
): Promise<{ alive: boolean; loadedBundles: OverlayBundleName[] }> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    return Promise.resolve({ alive: false, loadedBundles: [] });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ alive: false, loadedBundles: [] });
      }
    }, 350);

    try {
      chrome.tabs.sendMessage(tabId, { type: 'FG_PING' }, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!chrome.runtime?.lastError && res?.ok) {
          resolve({
            alive: true,
            loadedBundles: Array.isArray(res.loadedBundles) ? res.loadedBundles : [],
          });
        } else {
          resolve({ alive: false, loadedBundles: [] });
        }
      });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ alive: false, loadedBundles: [] });
      }
    }
  });
}

/**
 * Ensures `content.js` is injected in an eligible already-open tab without duplicating it.
 */
export async function ensureContentScriptInjected(
  tabId: number
): Promise<{ ready: boolean; loadedBundles: OverlayBundleName[] }> {
  const existing = pendingContentInjections.get(tabId);
  if (existing) return existing;

  const task = (async (): Promise<{ ready: boolean; loadedBundles: OverlayBundleName[] }> => {
    if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab?.url || tab.discarded || !isEligibleWebUrl(tab.url) || isWebstoreUrl(tab.url)) {
          return { ready: false, loadedBundles: [] };
        }
      } catch {
        return { ready: false, loadedBundles: [] };
      }
    }

    const ping = await pingContentScript(tabId);
    if (ping.alive) {
      return { ready: true, loadedBundles: ping.loadedBundles };
    }

    if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
      return { ready: true, loadedBundles: [] };
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      return { ready: true, loadedBundles: [] };
    } catch {
      return { ready: false, loadedBundles: [] };
    }
  })();

  pendingContentInjections.set(tabId, task);
  try {
    return await task;
  } finally {
    if (pendingContentInjections.get(tabId) === task) {
      pendingContentInjections.delete(tabId);
    }
  }
}

export async function ensureContentScriptForActiveTabs(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  try {
    const activeTabs = await chrome.tabs.query({ active: true });
    await Promise.all(
      activeTabs.map(async (tab) => {
        if (
          tab.id !== undefined &&
          !tab.discarded &&
          tab.status !== 'loading' &&
          isEligibleWebUrl(tab.url) &&
          !isWebstoreUrl(tab.url)
        ) {
          await ensureContentScriptInjected(tab.id);
        }
      })
    );
  } catch {
    // Ignore tab query errors
  }
}

export async function injectOverlayBundles(
  tabId: number,
  bundles: OverlayBundleName[]
): Promise<boolean> {
  const { ready, loadedBundles } = await ensureContentScriptInjected(tabId);
  if (!ready) {
    return false;
  }
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return true;
  }
  const loadedSet = new Set<OverlayBundleName>(loadedBundles);
  const targetBundles: OverlayBundleName[] = ['shadowHost', ...bundles];
  const files: string[] = [];
  for (const b of targetBundles) {
    if (loadedSet.has(b)) continue;
    const file = OVERLAY_BUNDLE_FILES[b];
    if (file && !files.includes(file)) {
      files.push(file);
    }
  }
  if (files.length === 0) {
    return true;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files,
    });
    return true;
  } catch {
    return false;
  }
}

export async function sendOverlayMessage(
  tabId: number,
  bundles: OverlayBundleName[],
  payload: any
): Promise<boolean> {
  const injected = await injectOverlayBundles(tabId, bundles);
  if (!injected) return false;
  sendTabMessageSafe(tabId, payload);
  return true;
}

function hideTransientCardsOnTab(tabId: number) {
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
}

export async function clearCardOwnership(exceptTabId?: number): Promise<void> {
  const prevOwner = await getActiveCardOwnerTabId();
  if (prevOwner !== null && prevOwner !== exceptTabId) {
    hideTransientCardsOnTab(prevOwner);
  }
  if (exceptTabId === undefined) {
    await setActiveCardOwnerTabId(null);
  }
}

export async function isGuardianPromptDismissed(): Promise<boolean> {
  if (fallbackSessionPromptDismissed) return true;
  if (typeof chrome === 'undefined' || !chrome.storage?.session?.get) {
    return false;
  }
  try {
    const res = await chrome.storage.session.get([SESSION_STORAGE_KEYS.GUARDIAN_PROMPT_DISMISSED]);
    const dismissed = Boolean(res?.[SESSION_STORAGE_KEYS.GUARDIAN_PROMPT_DISMISSED]);
    if (dismissed) fallbackSessionPromptDismissed = true;
    return dismissed;
  } catch {
    return fallbackSessionPromptDismissed;
  }
}

export async function dismissGuardianPromptForSession(): Promise<void> {
  fallbackSessionPromptDismissed = true;
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
    try {
      await chrome.storage.session.set({
        [SESSION_STORAGE_KEYS.GUARDIAN_PROMPT_DISMISSED]: true,
      });
    } catch {
      // Ignore session storage errors
    }
  }
  await clearCardOwnership();
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
}

async function isWindowFocusedSafe(windowId?: number): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.windows?.get || windowId === undefined) {
    return true;
  }
  try {
    const win = await chrome.windows.get(windowId);
    return Boolean(win?.focused && win.state !== 'minimized');
  } catch {
    return false;
  }
}

async function isTabActiveSafe(tabId: number): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.get) return true;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.active || !isEligibleWebUrl(tab.url)) return false;
    return await isWindowFocusedSafe(tab.windowId);
  } catch {
    return false;
  }
}

async function showCompletionCardOnSingleTab(
  tabId: number,
  pending: GuardianCompletedPending
): Promise<boolean> {
  if (!(await isTabActiveSafe(tabId))) {
    hideTransientCardsOnTab(tabId);
    return false;
  }
  await clearCardOwnership(tabId);
  await setActiveCardOwnerTabId(tabId);
  return sendOverlayMessage(tabId, ['completionCard'], {
    type: 'GUARDIAN_SHOW_COMPLETION_CARD',
    pending,
  });
}

async function showFocusInviteOnSingleTab(
  tabId: number,
  defaultStrictMode: boolean
): Promise<boolean> {
  if (!(await isTabActiveSafe(tabId))) {
    hideTransientCardsOnTab(tabId);
    return false;
  }
  await clearCardOwnership(tabId);
  await setActiveCardOwnerTabId(tabId);
  return sendOverlayMessage(tabId, ['focusInvite'], {
    type: 'GUARDIAN_SHOW_FOCUS_INVITE',
    defaultStrictMode,
  });
}

export async function openGoalPromptOnTab(
  tabId: number,
  options?: { reasonText?: string; defaultStrictMode?: boolean }
): Promise<boolean> {
  return sendOverlayMessage(tabId, ['goalPrompt'], {
    type: 'GUARDIAN_SHOW_GOAL_PROMPT',
    reasonText: options?.reasonText,
    defaultStrictMode: Boolean(options?.defaultStrictMode),
  });
}

function sendTabContextMessageOnce(
  tabId: number,
  payload: { type: 'GUARDIAN_REQUEST_CONTEXT' | 'GUARDIAN_REQUEST_DETAILS'; includeDetails?: boolean }
): Promise<{ ctx: TabContextPayload | null; noReceiver: boolean }> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    return Promise.resolve({ ctx: null, noReceiver: false });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ctx: null, noReceiver: false });
      }
    }, 2500);

    try {
      chrome.tabs.sendMessage(tabId, payload, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const err = chrome.runtime?.lastError;
        if (err) {
          resolve({ ctx: null, noReceiver: true });
        } else if (!res?.url) {
          resolve({ ctx: null, noReceiver: false });
        } else {
          resolve({ ctx: res as TabContextPayload, noReceiver: false });
        }
      });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ctx: null, noReceiver: true });
      }
    }
  });
}

async function requestQuickTabContextSafe(tabId: number): Promise<TabContextPayload | null> {
  const first = await sendTabContextMessageOnce(tabId, { type: 'GUARDIAN_REQUEST_CONTEXT' });
  if (first.ctx || !first.noReceiver) {
    return first.ctx;
  }
  const ensured = await ensureContentScriptInjected(tabId);
  if (!ensured.ready) return null;
  const retry = await sendTabContextMessageOnce(tabId, { type: 'GUARDIAN_REQUEST_CONTEXT' });
  return retry.ctx;
}

async function requestTabContextSafe(
  tabId: number,
  includeDetails: boolean = false
): Promise<TabContextPayload | null> {
  const payload = includeDetails
    ? { type: 'GUARDIAN_REQUEST_CONTEXT' as const, includeDetails: true }
    : { type: 'GUARDIAN_REQUEST_DETAILS' as const };
  const first = await sendTabContextMessageOnce(tabId, payload);
  if (first.ctx || !first.noReceiver) {
    return first.ctx;
  }
  const ensured = await ensureContentScriptInjected(tabId);
  if (!ensured.ready) return null;
  const retry = await sendTabContextMessageOnce(tabId, payload);
  return retry.ctx;
}

function requestTabDetailsSafe(tabId: number): Promise<TabContextPayload | null> {
  return requestTabContextSafe(tabId, false);
}

/**
 * Re-checks a tab for Wait & Watch (2-minute follow-up) or periodic checks,
 * fetching full page details so unchanged URLs/titles still reflect new page content.
 */
export async function recheckTabForGuardian(
  tabId: number,
  options?: { isWaitRecheck?: boolean; requireActive?: boolean }
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.get) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || tab.discarded || !isEligibleWebUrl(tab.url)) {
      pendingWaitRecheckTabs.delete(tabId);
      return;
    }
    const domain = getDomainFromUrl(tab.url) || '';
    const urlKey = normalizeGuardianUrl(tab.url, domain);

    if (options?.requireActive) {
      const isFocusedActive = Boolean(tab.active) && (await isWindowFocusedSafe(tab.windowId));
      if (!isFocusedActive) {
        if (options?.isWaitRecheck && urlKey) {
          const state = await getGuardianStorageState();
          const { activeSession, isOnBreak } = resolveEffectiveSession(
            state.session,
            state.focusSession,
            state.settings,
            Date.now()
          );
          if (activeSession && !isOnBreak) {
            pendingWaitRecheckTabs.set(tabId, { sessionId: activeSession.id, urlKey });
          }
        }
        return;
      }
    }

    pendingWaitRecheckTabs.delete(tabId);
    const ctx = await requestTabContextSafe(tabId, true);
    const payload: TabContextPayload = ctx || {
      url: tab.url,
      domain,
      title: tab.title || '',
    };
    await evaluateTabForGuardian(tabId, payload, true, {
      isWaitRecheck: Boolean(options?.isWaitRecheck),
    });
  } catch {
    // Tab closed or unavailable
  }
}

export function sendTabMessageSafe(tabId: number, payload: any) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return;
  try {
    chrome.tabs.sendMessage(tabId, payload, () => {
      void chrome.runtime?.lastError;
    });
  } catch {
    // Ignore disconnected tab errors
  }
}

export async function openGuardianSidePanel(tabId?: number, windowId?: number) {
  if (typeof chrome === 'undefined' || !chrome.sidePanel?.open) return;
  if (tabId !== undefined) {
    try {
      await chrome.sidePanel.open({ tabId });
      return;
    } catch (err) {
      if (windowId === undefined) {
        console.warn('[Guardian] Could not open sidePanel by tabId:', err);
        return;
      }
    }
  }
  if (windowId !== undefined) {
    try {
      await chrome.sidePanel.open({ windowId });
      return;
    } catch (err) {
      console.warn('[Guardian] Could not open sidePanel by windowId:', err);
      return;
    }
  }
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.id !== undefined) {
      await chrome.sidePanel.open({ tabId: tabs[0].id });
    }
  } catch (err) {
    console.warn('[Guardian] Could not open sidePanel automatically:', err);
  }
}

export async function clearTabRecheckAlarm(tabId: number) {
  pendingWaitRecheckTabs.delete(tabId);
  if (typeof chrome === 'undefined' || !chrome.alarms?.clear) return;
  try {
    await chrome.alarms.clear(`${GUARDIAN_RECHECK_PREFIX}${tabId}`);
  } catch {
    // Ignore
  }
}

export async function clearAllGuardianRecheckAlarms() {
  pendingWaitRecheckTabs.clear();
  if (typeof chrome === 'undefined' || !chrome.alarms?.getAll) return;
  try {
    const alarms = await chrome.alarms.getAll();
    await Promise.all(
      alarms
        .filter((a) => a.name.startsWith(GUARDIAN_RECHECK_PREFIX))
        .map((a) => chrome.alarms.clear(a.name))
    );
  } catch {
    // Ignore
  }
}

async function verifyTabStillOnUrl(tabId: number, expectedUrlKey: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.get) return true;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url) return false;
    const domain = getDomainFromUrl(tab.url) || '';
    const currentUrlKey = normalizeGuardianUrl(tab.url, domain);
    return currentUrlKey === expectedUrlKey;
  } catch {
    // Tab closed or unavailable
    return false;
  }
}

export async function getGuardianStorageState(): Promise<{
  session: GuardianGoalSession | null;
  focusSession: FocusSession | null;
  verdicts: SessionVerdictsMap;
  completedPending: GuardianCompletedPending | null;
  pendingAppeal: GuardianAppealContext | null;
  settings: any;
  isBlockAllExceptEnabled: boolean;
  focusAllowedSites: string[];
}> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return {
      session: null,
      focusSession: null,
      verdicts: {},
      completedPending: null,
      pendingAppeal: null,
      settings: {},
      isBlockAllExceptEnabled: false,
      focusAllowedSites: [],
    };
  }
  const res = await chrome.storage.local.get([
    STORAGE_KEYS.GUARDIAN_SESSION,
    STORAGE_KEYS.FOCUS_SESSION,
    STORAGE_KEYS.GUARDIAN_VERDICTS,
    STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING,
    STORAGE_KEYS.GUARDIAN_PENDING_APPEAL,
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED,
    STORAGE_KEYS.FOCUS_ALLOWED_SITES,
  ]);
  let settings = (res[STORAGE_KEYS.SETTINGS] as any) || {};
  if (!settings || settings.aiInferenceMode === undefined) {
    try {
      const dbSettings = await dbService.getSettings();
      if (dbSettings) {
        settings = { ...dbSettings, ...settings };
      }
    } catch {
      // Ignore IDB errors in non-browser unit test contexts
    }
  }
  return {
    session: (res[STORAGE_KEYS.GUARDIAN_SESSION] as GuardianGoalSession) || null,
    focusSession: (res[STORAGE_KEYS.FOCUS_SESSION] as FocusSession) || null,
    verdicts: (res[STORAGE_KEYS.GUARDIAN_VERDICTS] as SessionVerdictsMap) || {},
    completedPending: (res[STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING] as GuardianCompletedPending) || null,
    pendingAppeal: (res[STORAGE_KEYS.GUARDIAN_PENDING_APPEAL] as GuardianAppealContext) || null,
    settings,
    isBlockAllExceptEnabled: Boolean(
      res[STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED] ?? settings?.isBlockAllExceptEnabled
    ),
    focusAllowedSites: Array.isArray(res[STORAGE_KEYS.FOCUS_ALLOWED_SITES])
      ? (res[STORAGE_KEYS.FOCUS_ALLOWED_SITES] as string[])
      : Array.isArray(settings?.focusAllowedSites)
      ? (settings.focusAllowedSites as string[])
      : [],
  };
}

/**
 * Resolves unified focus state across both `guardianSession` and `focusSession`
 * so Deep Work and first-site initialization never conflict or diverge.
 */
export function resolveEffectiveSession(
  guardianSession: GuardianGoalSession | null,
  focusSession: FocusSession | null,
  settings: any,
  now: number = Date.now()
): {
  activeSession: GuardianGoalSession | null;
  isOnBreak: boolean;
  wasExpired: boolean;
} {
  const focusBreakActive = Boolean(
    focusSession?.isActive &&
      focusSession?.isBreak &&
      (!focusSession.endTime || now < focusSession.endTime)
  );
  const guardianBreakActive = Boolean(guardianSession?.breakUntil && now < guardianSession.breakUntil);

  if (focusBreakActive || guardianBreakActive) {
    return { activeSession: null, isOnBreak: true, wasExpired: false };
  }

  const focusWorkActive = Boolean(
    focusSession?.isActive &&
      !focusSession?.isBreak &&
      (!focusSession.endTime || now < focusSession.endTime)
  );

  if (focusWorkActive && focusSession) {
    if (
      guardianSession &&
      guardianSession.isActive &&
      now < guardianSession.endsAt &&
      (!focusSession.sessionId || guardianSession.id === focusSession.sessionId)
    ) {
      return { activeSession: guardianSession, isOnBreak: false, wasExpired: false };
    }

    const durationSec = Math.max(60, focusSession.duration || 25 * 60);
    const endsAt = focusSession.endTime || now + Math.max(1, focusSession.remainingTime || durationSec) * 1000;
    const synthesized: GuardianGoalSession = {
      id: focusSession.sessionId || `fs_${focusSession.startTime || now}`,
      goal: (focusSession.task || '').trim() || 'Deep Work Focus',
      durationMinutes: Math.max(1, Math.round(durationSec / 60)),
      startedAt: focusSession.startTime || now,
      endsAt,
      strictMode: Boolean(focusSession.strictMode ?? settings?.strictMode),
      isActive: true,
      breakUntil: null,
    };
    return { activeSession: synthesized, isOnBreak: false, wasExpired: false };
  }

  if (guardianSession && guardianSession.isActive && now < guardianSession.endsAt) {
    return { activeSession: guardianSession, isOnBreak: false, wasExpired: false };
  }

  const wasExpired = Boolean(
    (guardianSession?.isActive && now >= guardianSession.endsAt) ||
      (focusSession?.isActive && focusSession.endTime && now >= focusSession.endTime)
  );

  return { activeSession: null, isOnBreak: false, wasExpired };
}

function broadcastTabsMessage(payload: any) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach((t) => {
      if (t.id !== undefined) {
        sendTabMessageSafe(t.id, payload);
      }
    });
  });
}

export interface EvaluateTabOptions {
  generateFn?: AIGenerateFn;
  isWaitRecheck?: boolean;
  retryAttempt?: number;
  retryDelayMs?: number;
}

async function notifyUserOfAI1OutageIfNeeded(params: {
  tabId: number;
  sessionId: string;
  errorCode?: string;
  notificationsEnabled: boolean;
}) {
  const { tabId, sessionId, errorCode, notificationsEnabled } = params;
  if (notifiedAI1FailureSessionId === sessionId) return;

  if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
    try {
      const res = await chrome.storage.session.get([SESSION_STORAGE_KEYS.AI1_OUTAGE_NOTIFIED_SESSION]);
      if (res?.[SESSION_STORAGE_KEYS.AI1_OUTAGE_NOTIFIED_SESSION] === sessionId) {
        notifiedAI1FailureSessionId = sessionId;
        return;
      }
    } catch {
      // Ignore session storage errors
    }
  }

  notifiedAI1FailureSessionId = sessionId;
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
    try {
      await chrome.storage.session.set({
        [SESSION_STORAGE_KEYS.AI1_OUTAGE_NOTIFIED_SESSION]: sessionId,
      });
    } catch {
      // Ignore session storage errors
    }
  }

  const message =
    errorCode === 'AUTH_REQUIRED'
      ? 'Sign in with Google in Settings to resume AI1 tab checks. Your focus session continues.'
      : 'AI1 tab screening is not working right now. Your focus session will continue.';

  let toastShown = false;
  if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
    const activeTabId = (await isTabActiveSafe(tabId))
      ? tabId
      : await getBestActiveEligibleTabId();
    if (activeTabId !== undefined) {
      toastShown = await sendOverlayMessage(activeTabId, ['manualRules'], {
        type: 'GUARDIAN_AI1_UNAVAILABLE_NOTICE',
        message,
        errorCode,
      });
    }
  }

  if (!toastShown && notificationsEnabled && typeof chrome !== 'undefined' && chrome.notifications?.create) {
    try {
      chrome.notifications.create('guardian-ai1-unavailable', {
        type: 'basic',
        iconUrl: '/icons/icon128.png',
        title: 'AI1 Tab Screening Unavailable',
        message,
      });
    } catch {
      // Ignore notification errors
    }
  }
}

async function runScheduledAI1Retry(
  tabId: number,
  expectedSessionId: string,
  expectedUrlKey: string,
  fallbackCtx: TabContextPayload,
  retryAttempt: number,
  options?: EvaluateTabOptions
) {
  try {
    const state = await getGuardianStorageState();
    const { activeSession, isOnBreak } = resolveEffectiveSession(
      state.session,
      state.focusSession,
      state.settings,
      Date.now()
    );
    if (isOnBreak || !activeSession || activeSession.id !== expectedSessionId) {
      return;
    }

    let payload: TabContextPayload = fallbackCtx;
    if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
      const tab = await chrome.tabs.get(tabId);
      if (!tab?.url || tab.discarded || !isEligibleWebUrl(tab.url)) return;
      const currentDomain = getDomainFromUrl(tab.url) || '';
      if (normalizeGuardianUrl(tab.url, currentDomain) !== expectedUrlKey) return;
      const freshCtx = await requestTabContextSafe(tabId, true);
      payload = freshCtx || {
        url: tab.url,
        domain: currentDomain,
        title: tab.title || '',
      };
    }

    await evaluateTabForGuardian(tabId, payload, true, {
      generateFn: options?.generateFn,
      isWaitRecheck: options?.isWaitRecheck,
      retryAttempt,
      retryDelayMs: options?.retryDelayMs,
    });
  } catch {
    // Tab closed or unavailable
  }
}

async function handleAI1EvaluationFailure(params: {
  tabId: number;
  session: GuardianGoalSession;
  ctx: TabContextPayload;
  urlKey: string;
  source?: 'on_device' | 'in_cloud';
  failureReason?: string;
  errorCode?: string;
  onDeviceStatus?: OnDeviceStatus;
  notificationsEnabled: boolean;
  options?: EvaluateTabOptions;
}) {
  const {
    tabId,
    session,
    ctx,
    urlKey,
    source,
    failureReason,
    errorCode,
    onDeviceStatus,
    notificationsEnabled,
    options,
  } = params;
  const currentAttempt = options?.retryAttempt ?? 0;

  // Fresh install / local model still downloading or awaiting 1-click setup:
  // never treat transient setup states as an alarming "AI1 Tab Screening Unavailable" outage.
  if (
    (onDeviceStatus === 'downloading' || onDeviceStatus === 'downloadable') &&
    (errorCode === 'AUTH_REQUIRED' || errorCode === 'UNAVAILABLE' || !errorCode)
  ) {
    void recordAIRuntimeHealth({
      status: 'fallback',
      source: 'on_device',
      errorCode,
      onDeviceStatus,
      reason:
        onDeviceStatus === 'downloading'
          ? 'Local AI is finishing setup — basic distraction blocking is active.'
          : 'Local AI needs a quick one-time setup click in the side panel, or sign in for Cloud AI.',
    });
    if (onDeviceStatus === 'downloading' && currentAttempt === 0) {
      const nextAttempt = currentAttempt + 1;
      const delayMs = options?.retryDelayMs ?? 15_000;
      clearTabRetryState(tabId);
      const timer = setTimeout(() => {
        tabRetryState.delete(tabId);
        void runScheduledAI1Retry(tabId, session.id, urlKey, ctx, nextAttempt, options);
      }, delayMs);
      tabRetryState.set(tabId, {
        urlKey,
        sessionId: session.id,
        attempt: nextAttempt,
        timer,
      });
    }
    return;
  }

  consecutiveAI1Failures += 1;

  const isContinuousFailure = consecutiveAI1Failures >= AI1_CONTINUOUS_FAILURE_THRESHOLD;
  if (isContinuousFailure) {
    void recordAIRuntimeHealth({
      status: 'fail_open',
      source,
      reason: failureReason,
      errorCode,
    });
    await notifyUserOfAI1OutageIfNeeded({
      tabId,
      sessionId: session.id,
      errorCode,
      notificationsEnabled,
    });
  }

  // Retry once every few seconds when AI1 fails transiently, stopping once max retries
  // for this tab/URL or the continuous outage threshold is reached.
  if (currentAttempt < AI1_MAX_RETRIES_PER_EVAL && !isContinuousFailure) {
    const nextAttempt = currentAttempt + 1;
    const delayMs = options?.retryDelayMs ?? AI1_RETRY_DELAY_MS;
    clearTabRetryState(tabId);

    const timer = setTimeout(() => {
      tabRetryState.delete(tabId);
      void runScheduledAI1Retry(tabId, session.id, urlKey, ctx, nextAttempt, options);
    }, delayMs);

    tabRetryState.set(tabId, {
      urlKey,
      sessionId: session.id,
      attempt: nextAttempt,
      timer,
    });
  }
}

/**
 * Evaluates a tab against the active focus session via AI1, enforcing session-scoped
 * caching, content-fingerprint checks, Wait & Watch alarms, and navigation race guards.
 */
export async function evaluateTabForGuardian(
  tabId: number,
  ctx: TabContextPayload,
  forceRecheck: boolean = false,
  options?: EvaluateTabOptions
) {
  if (!isEligibleWebUrl(ctx.url)) {
    nextTabSeq(tabId, (ctx.url || '').toLowerCase());
    abortActiveTabEval(tabId);
    tabConfirmedBlockUrlKey.delete(tabId);
    clearTabRetryState(tabId);
    await clearTabRecheckAlarm(tabId);
    hideTransientCardsOnTab(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    return;
  }

  const domain = ctx.domain || getDomainFromUrl(ctx.url) || '';
  if (!domain) return;

  const urlKey = normalizeGuardianUrl(ctx.url, domain);
  let finalTitle = (ctx.title || '').replace(/\s+/g, ' ').trim();
  let finalHeadings = (ctx.headings || '').replace(/\s+/g, ' ').trim();
  let finalSnippet = (ctx.snippet || '').replace(/\s+/g, ' ').trim();
  let titleFingerprint = computeTitleFingerprint(finalTitle);
  let contentFingerprint = computeContentFingerprint(
    finalTitle,
    [finalHeadings, finalSnippet].filter(Boolean).join(' ')
  );

  const now = Date.now();

  let state = await getGuardianStorageState();

  let { activeSession, isOnBreak, wasExpired } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    now
  );

  // If session expired while alarm hadn't fired yet, transition cleanly to completion pending
  if (wasExpired) {
    const expiredAt = state.session?.endsAt || state.focusSession?.endTime || now;
    if (now - expiredAt < 2 * 60 * 60_000) {
      await completeGuardianSessionToPending({ showCardOnActiveTab: false });
    } else {
      await deactivateGuardianSessionState({ clearBreak: false });
    }
    state = await getGuardianStorageState();
    ({ activeSession, isOnBreak } = resolveEffectiveSession(
      state.session,
      state.focusSession,
      state.settings,
      Date.now()
    ));
  }

  const { verdicts, settings, completedPending } = state;

  // Active break -> supersede any older eval and never block or prompt
  if (isOnBreak) {
    nextTabSeq(tabId, urlKey);
    abortActiveTabEval(tabId);
    tabConfirmedBlockUrlKey.delete(tabId);
    clearTabRetryState(tabId);
    await clearTabRecheckAlarm(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    return;
  }

  // Completed session waiting for user to Finish or Extend -> show completion card on single focused active tab
  if (!activeSession && completedPending) {
    nextTabSeq(tabId, urlKey);
    abortActiveTabEval(tabId);
    tabConfirmedBlockUrlKey.delete(tabId);
    clearTabRetryState(tabId);
    await clearTabRecheckAlarm(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    if (await isTabActiveSafe(tabId)) {
      await showCompletionCardOnSingleTab(tabId, completedPending);
    } else {
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
    }
    return;
  }

  // No active focus session -> show non-intrusive invite card only on the single focused active tab
  if (!activeSession) {
    nextTabSeq(tabId, urlKey);
    abortActiveTabEval(tabId);
    tabConfirmedBlockUrlKey.delete(tabId);
    clearTabRetryState(tabId);
    await clearTabRecheckAlarm(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
    const dismissed = await isGuardianPromptDismissed();
    if (!dismissed && (await isTabActiveSafe(tabId))) {
      await showFocusInviteOnSingleTab(tabId, Boolean(settings?.strictMode));
    } else {
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
    }
    return;
  }

  // Session is active -> ensure invite/goal/completion cards are dismissed on this tab
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_COMPLETION_CARD' });

  const pendingWait = pendingWaitRecheckTabs.get(tabId);
  const matchesPendingWait = Boolean(
    pendingWait && pendingWait.sessionId === activeSession.id && pendingWait.urlKey === urlKey
  );
  pendingWaitRecheckTabs.delete(tabId);
  const effectiveIsWaitRecheck = Boolean(options?.isWaitRecheck || matchesPendingWait);
  const effectiveForceRecheck = Boolean(forceRecheck || matchesPendingWait);

  // Check session-scoped cache (keyed by session + urlKey + dual title/content fingerprints)
  const cached = lookupCachedDecision(
    verdicts,
    activeSession.id,
    urlKey,
    domain,
    { contentFingerprint, titleFingerprint },
    now,
    effectiveForceRecheck
  );

  if (cached) {
    nextTabSeq(tabId, urlKey);
    abortActiveTabEval(tabId);
    clearTabRetryState(tabId);
    await clearTabRecheckAlarm(tabId);

    if (cached.verdict === 0) {
      tabConfirmedBlockUrlKey.delete(tabId);
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
      return;
    }
    if (cached.verdict === 2) {
      tabConfirmedBlockUrlKey.set(tabId, urlKey);
      await sendOverlayMessage(tabId, ['blockscreen'], {
        type: 'GUARDIAN_SHOW_BLOCK',
        verdict: 2,
        goal: activeSession.goal,
        reason: cached.reason,
        targetUrl: ctx.url,
        strictMode: activeSession.strictMode,
        autoTriggered: false,
      });
      return;
    }
  }

  let categoryIndex: number | undefined;

  // 0ms Local Fast-Path (only after checking session cache/overrides, skipped when mock generateFn is injected)
  if (!options?.generateFn) {
    let hasManualBlockRule = false;
    try {
      const [cat, rules] = await Promise.all([
        dbService.getCategory(domain).catch(() => undefined),
        dbService.getRules().catch(() => []),
      ]);
      categoryIndex = cat;
      hasManualBlockRule = (rules || []).some((r) => {
        if (!r.isEnabled || !r.methods?.blockNow) return false;
        if (!r.websites?.some((w) => isDomainMatch(w, domain))) return false;
        const hasException =
          r.exceptions &&
          Object.entries(r.exceptions).some(
            ([domKey, urls]) =>
              isDomainMatch(domKey, domain) &&
              Array.isArray(urls) &&
              urls.some((u) => {
                const match = u.match(/^(.*?)\s*\((.*?)\)$/);
                return isUrlMatch(match ? match[1].trim() : u, ctx.url);
              })
          );
        return !hasException;
      });
    } catch {
      // Ignore IDB lookup errors in constrained environments
    }

    const fastPath = evaluateLocalFastPath({
      goal: activeSession.goal,
      url: ctx.url,
      domain,
      categoryIndex,
      isBlockAllExceptEnabled: state.isBlockAllExceptEnabled,
      focusAllowedSites: state.focusAllowedSites,
      hasManualBlockRule,
    });

    if (fastPath) {
      nextTabSeq(tabId, urlKey);
      abortActiveTabEval(tabId);
      clearTabRetryState(tabId);
      await clearTabRecheckAlarm(tabId);
      if (fastPath.verdict === 0) {
        tabConfirmedBlockUrlKey.delete(tabId);
        sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
        return;
      }
      if (fastPath.verdict === 2) {
        tabConfirmedBlockUrlKey.set(tabId, urlKey);
        await sendOverlayMessage(tabId, ['blockscreen'], {
          type: 'GUARDIAN_SHOW_BLOCK',
          verdict: 2,
          goal: activeSession.goal,
          reason: fastPath.reason,
          targetUrl: ctx.url,
          strictMode: activeSession.strictMode,
          autoTriggered: false,
        });
        return;
      }
    }
  }

  // Coalesce concurrent evaluations for the same tab + session + urlKey so overlapping triggers
  // (onActivated, onFocusChanged, DOMContentLoaded, titleObserver) never race or self-cancel.
  const fingerprintKey = contentFingerprint || titleFingerprint;
  const existingEval = activeTabEvals.get(tabId);
  if (existingEval) {
    if (existingEval.sessionId === activeSession.id && existingEval.urlKey === urlKey) {
      const pendingCtx = existingEval.pendingFollowUp?.ctx;
      const pendingFp = pendingCtx
        ? computeContentFingerprint(
            pendingCtx.title,
            [pendingCtx.headings, pendingCtx.snippet].filter(Boolean).join(' ')
          ) || computeTitleFingerprint(pendingCtx.title)
        : '';
      if (
        !forceRecheck &&
        (existingEval.fingerprintKey === fingerprintKey ||
          (Boolean(pendingCtx) && pendingFp === fingerprintKey))
      ) {
        return;
      }
      existingEval.pendingFollowUp = {
        ctx: {
          url: ctx.url,
          domain,
          title: finalTitle,
          headings: finalHeadings,
          snippet: finalSnippet,
        },
        forceRecheck,
        options,
      };
      return;
    }
    existingEval.pendingFollowUp = null;
    try {
      existingEval.controller.abort();
    } catch {
      // Ignore abort errors
    }
    activeTabEvals.delete(tabId);
  }

  if (options?.retryAttempt === undefined) {
    clearTabRetryState(tabId);
  }
  const mySeq = nextTabSeq(tabId, urlKey);
  const controller = new AbortController();
  const activeEval: ActiveTabEval = {
    seq: mySeq,
    sessionId: activeSession.id,
    urlKey,
    fingerprintKey,
    controller,
    pendingFollowUp: null,
  };
  activeTabEvals.set(tabId, activeEval);
  let streamLaunchPromise: Promise<void> | null = null;
  let shouldRunFollowUp = false;

  try {
    if (matchesPendingWait && !finalSnippet) {
      const fullCtx = await requestTabContextSafe(tabId, true);
      if (controller.signal.aborted) {
        return;
      }
      if (fullCtx) {
        finalTitle = (fullCtx.title || finalTitle).replace(/\s+/g, ' ').trim();
        finalHeadings = (fullCtx.headings || finalHeadings).replace(/\s+/g, ' ').trim();
        finalSnippet = (fullCtx.snippet || finalSnippet).replace(/\s+/g, ' ').trim();
        titleFingerprint = computeTitleFingerprint(finalTitle);
        contentFingerprint = computeContentFingerprint(
          finalTitle,
          [finalHeadings, finalSnippet].filter(Boolean).join(' ')
        );
      }
    }

    const inferenceMode = normalizeInferencePreference(settings?.aiInferenceMode);
    const cloudModel = normalizeCloudModel(settings?.aiCloudModel);
    const isGenericLabel = (value: string): boolean => {
      const lower = value.trim().toLowerCase();
      if (!lower) return true;
      if (
        /^(home|dashboard|index|untitled|loading\.{0,3}|new tab|app|feed|welcome|sign in|log in|login|profile|settings|explore|search)$/i.test(
          lower
        )
      ) {
        return true;
      }
      return lower.split(/\s+/).filter(Boolean).length < 2;
    };
    const hasMeaningfulQuickContext =
      Boolean(finalSnippet) || (Boolean(finalHeadings) && !isGenericLabel(finalHeadings));
    const isGenericOrEmptyTitle = isGenericLabel(finalTitle);
    const needsStage2SafetyNet = !hasMeaningfulQuickContext && isGenericOrEmptyTitle;

    let activeStreamId = '';
    let streamedVerdictShown: 2 | null = null;
    let streamOverlayReady = false;
    let latestStreamedReason = '';

    const createStreamPass = () => {
      const streamId = `fg_stream_${tabId}_${mySeq}_${Date.now()}`;
      activeStreamId = streamId;
      streamedVerdictShown = null;
      streamOverlayReady = false;
      latestStreamedReason = '';
      streamLaunchPromise = null;

      const isPassCurrent = () => {
        if (activeStreamId !== streamId) return false;
        const latestSeq = tabEvalState.get(tabId);
        return Boolean(latestSeq && latestSeq.seq === mySeq && latestSeq.urlKey === urlKey);
      };

      return {
        streamId,
        callbacks: {
          onVerdictDetected: (v: 2) => {
            if (!isPassCurrent()) return;
            streamedVerdictShown = v;
            const isStrict = Boolean(activeSession.strictMode);
            streamLaunchPromise = (async () => {
              const stillOnUrl = await verifyTabStillOnUrl(tabId, urlKey);
              if (!stillOnUrl || !isPassCurrent()) {
                streamedVerdictShown = null;
                return;
              }
              await clearTabRecheckAlarm(tabId);
              const sent = await sendOverlayMessage(tabId, ['blockscreen'], {
                type: 'GUARDIAN_SHOW_BLOCK',
                verdict: v,
                goal: activeSession.goal,
                reason: latestStreamedReason,
                targetUrl: ctx.url,
                strictMode: isStrict,
                autoTriggered: false,
                streaming: true,
                streamId,
              });
              if (sent && isPassCurrent()) {
                streamOverlayReady = true;
                if (latestStreamedReason) {
                  sendTabMessageSafe(tabId, {
                    type: 'GUARDIAN_UPDATE_BLOCK_REASON',
                    streamId,
                    targetUrl: ctx.url,
                    reason: latestStreamedReason,
                    done: false,
                  });
                }
              }
            })();
          },
          onReasonChunk: (partialReason: string) => {
            if (!isPassCurrent()) return;
            latestStreamedReason = partialReason;
            if (streamOverlayReady) {
              sendTabMessageSafe(tabId, {
                type: 'GUARDIAN_UPDATE_BLOCK_REASON',
                streamId,
                targetUrl: ctx.url,
                reason: partialReason,
                done: false,
              });
            }
          },
        },
      };
    };

    const stage1Stream = !options?.generateFn ? createStreamPass() : null;

    let decision = await evaluateFocusDecision(
      {
        goal: activeSession.goal,
        domain,
        url: ctx.url,
        title: finalTitle,
        headings: finalHeadings,
        snippet: finalSnippet,
        strictMode: Boolean(activeSession.strictMode),
        isWaitRecheck: effectiveIsWaitRecheck,
      },
      {
        inferenceMode,
        cloudModel,
        allowMoreInfo: needsStage2SafetyNet,
        generateFn: options?.generateFn,
        streamCallbacks: stage1Stream?.callbacks,
        signal: controller.signal,
      }
    );

    if (streamLaunchPromise) {
      await streamLaunchPromise;
    }
    if (controller.signal.aborted) {
      return;
    }

    const passesRaceChecks = async (): Promise<ReturnType<typeof resolveEffectiveSession> & { latestState?: Awaited<ReturnType<typeof getGuardianStorageState>> }> => {
      const latestSeq = tabEvalState.get(tabId);
      if (!latestSeq || latestSeq.seq !== mySeq || latestSeq.urlKey !== urlKey) {
        return { activeSession: null, isOnBreak: false, wasExpired: false };
      }
      const stillOnTabUrl = await verifyTabStillOnUrl(tabId, urlKey);
      if (!stillOnTabUrl) {
        return { activeSession: null, isOnBreak: false, wasExpired: false };
      }
      const latestState = await getGuardianStorageState();
      const resolved = resolveEffectiveSession(
        latestState.session,
        latestState.focusSession,
        latestState.settings,
        Date.now()
      );
      if (resolved.isOnBreak || !resolved.activeSession || resolved.activeSession.id !== activeSession.id) {
        return { activeSession: null, isOnBreak: false, wasExpired: false };
      }
      return { ...resolved, latestState };
    };

    let raceResult = await passesRaceChecks();
    if (!raceResult.activeSession || !raceResult.latestState) {
      return;
    }

    // Stage 2: If URL + title was insufficient, request headings + truncated textContent and re-evaluate
    if (decision.needsMoreInfo && !hasMeaningfulQuickContext) {
      const details = await requestTabDetailsSafe(tabId);
      raceResult = await passesRaceChecks();
      if (!raceResult.activeSession || !raceResult.latestState) {
        return;
      }

      if (details) {
        finalTitle = (details.title || finalTitle).replace(/\s+/g, ' ').trim();
        finalHeadings = (details.headings || '').replace(/\s+/g, ' ').trim();
        finalSnippet = (details.snippet || '').replace(/\s+/g, ' ').trim();
        titleFingerprint = computeTitleFingerprint(finalTitle);
        contentFingerprint = computeContentFingerprint(
          finalTitle,
          [finalHeadings, finalSnippet].filter(Boolean).join(' ')
        );

        const stage2Stream = !options?.generateFn ? createStreamPass() : null;

        decision = await evaluateFocusDecision(
          {
            goal: activeSession.goal,
            domain,
            url: ctx.url,
            title: finalTitle,
            headings: finalHeadings,
            snippet: finalSnippet,
            strictMode: Boolean(activeSession.strictMode),
            isWaitRecheck: effectiveIsWaitRecheck,
          },
          {
            inferenceMode,
            cloudModel,
            allowMoreInfo: false,
            generateFn: options?.generateFn,
            streamCallbacks: stage2Stream?.callbacks,
            signal: controller.signal,
          }
        );

        if (streamLaunchPromise) {
          await streamLaunchPromise;
        }
        if (controller.signal.aborted) {
          return;
        }

        raceResult = await passesRaceChecks();
        if (!raceResult.activeSession || !raceResult.latestState) {
          return;
        }
      } else {
        // Could not retrieve page details -> fail safe to allow
        decision = {
          verdict: 0,
          source: decision.source,
          rawText: decision.rawText,
          valid: false,
          needsMoreInfo: false,
          fallbackSafety: true,
          reason: 'Page details unavailable — allowing safely.',
        };
      }
    }

    const latestState = raceResult.latestState;
    const latestSession = raceResult.activeSession;

    if (decision.fallbackSafety) {
      await clearTabRecheckAlarm(tabId);
      const hasConfirmedBlockForUrl =
        tabConfirmedBlockUrlKey.get(tabId) === urlKey ||
        latestState.verdicts?.[latestSession.id]?.[urlKey]?.verdict === 2;
      if (!hasConfirmedBlockForUrl) {
        sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
      }
      await handleAI1EvaluationFailure({
        tabId,
        session: latestSession,
        ctx: {
          url: ctx.url,
          domain,
          title: finalTitle,
          headings: finalHeadings,
          snippet: finalSnippet,
        },
        urlKey,
        source: decision.source,
        failureReason: decision.error || decision.reason,
        errorCode: decision.errorCode,
        onDeviceStatus: decision.onDeviceStatus,
        notificationsEnabled: Boolean(latestState.settings?.notifications ?? true),
        options,
      });
      return;
    }

    clearTabRetryState(tabId);
    consecutiveAI1Failures = 0;
    shouldRunFollowUp = Boolean(activeEval.pendingFollowUp);

    const verdict: GuardianVerdictCode = decision.verdict;

    if (decision.fallbackUsed) {
      void recordAIRuntimeHealth({
        status: 'fallback',
        source: decision.source,
        reason: decision.fallbackReason,
      });
    } else if (decision.valid) {
      void recordAIRuntimeHealth({
        status: 'ok',
        source: decision.source,
      });
    }

    // Persist valid non-Wait&Watch verdicts (never persist fallback safety errors)
    if (decision.valid && verdict !== 1 && typeof chrome !== 'undefined' && chrome.storage?.local) {
      const record: GuardianDecisionRecord = {
        urlKey,
        domain,
        url: ctx.url,
        title: finalTitle,
        verdict,
        source: decision.source,
        decidedAt: Date.now(),
        reason: decision.reason,
        titleFingerprint,
        contentFingerprint,
      };
      const updatedVerdicts = storeCachedDecision(latestState.verdicts, latestSession.id, record);
      await chrome.storage.local.set({ [STORAGE_KEYS.GUARDIAN_VERDICTS]: updatedVerdicts });
    }

    // Execute Decision (0, 1, 2)
    if (verdict === 0) {
      tabConfirmedBlockUrlKey.delete(tabId);
      await clearTabRecheckAlarm(tabId);
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    } else if (verdict === 1) {
      // Wait & Watch: allow provisionally and schedule a single deduplicated re-check alarm (2 min)
      // unless this evaluation is already the Wait & Watch follow-up (avoid infinite 2-min loops).
      tabConfirmedBlockUrlKey.delete(tabId);
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
      await clearTabRecheckAlarm(tabId);
      if (!effectiveIsWaitRecheck && typeof chrome !== 'undefined' && chrome.alarms?.create) {
        chrome.alarms.create(`${GUARDIAN_RECHECK_PREFIX}${tabId}`, {
          delayInMinutes: WAIT_AND_WATCH_MINUTES,
        });
      }
    } else if (verdict === 2) {
      tabConfirmedBlockUrlKey.set(tabId, urlKey);
      await clearTabRecheckAlarm(tabId);
      const isStrict = Boolean(latestSession.strictMode);

      if (streamOverlayReady && streamedVerdictShown === verdict && activeStreamId) {
        sendTabMessageSafe(tabId, {
          type: 'GUARDIAN_UPDATE_BLOCK_REASON',
          streamId: activeStreamId,
          targetUrl: ctx.url,
          reason: decision.reason,
          done: true,
        });
      } else {
        await sendOverlayMessage(tabId, ['blockscreen'], {
          type: 'GUARDIAN_SHOW_BLOCK',
          verdict,
          goal: latestSession.goal,
          reason: decision.reason,
          targetUrl: ctx.url,
          strictMode: isStrict,
          autoTriggered: false,
        });
      }
    }
  } catch (err) {
    if (streamLaunchPromise) {
      await streamLaunchPromise.catch(() => {});
    }
    if (controller.signal.aborted) {
      return;
    }
    console.error('[Guardian] AI1 evaluation failed safely (allowing tab):', err);
    if (tabConfirmedBlockUrlKey.get(tabId) !== urlKey) {
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    }
    const latestSeq = tabEvalState.get(tabId);
    if (latestSeq && latestSeq.seq === mySeq && latestSeq.urlKey === urlKey) {
      await handleAI1EvaluationFailure({
        tabId,
        session: activeSession,
        ctx: {
          url: ctx.url,
          domain,
          title: finalTitle,
          headings: finalHeadings,
          snippet: finalSnippet,
        },
        urlKey,
        failureReason: err instanceof Error ? err.message : String(err),
        errorCode: err instanceof AIServiceError ? err.code : undefined,
        onDeviceStatus: err instanceof AIServiceError ? err.onDeviceStatus : undefined,
        notificationsEnabled: Boolean(settings?.notifications ?? true),
        options,
      });
    }
  } finally {
    const followUp = activeEval.pendingFollowUp;
    if (activeTabEvals.get(tabId) === activeEval) {
      activeTabEvals.delete(tabId);
    }
    if (
      shouldRunFollowUp &&
      followUp &&
      !controller.signal.aborted &&
      tabEvalState.get(tabId)?.seq === mySeq &&
      tabEvalState.get(tabId)?.urlKey === urlKey
    ) {
      const followUpFp =
        computeContentFingerprint(
          followUp.ctx.title,
          [followUp.ctx.headings, followUp.ctx.snippet].filter(Boolean).join(' ')
        ) || computeTitleFingerprint(followUp.ctx.title);
      const currentFp = contentFingerprint || titleFingerprint;
      if (followUp.forceRecheck || (followUpFp && followUpFp !== currentFp)) {
        void evaluateTabForGuardian(tabId, followUp.ctx, followUp.forceRecheck, followUp.options);
      }
    }
  }
}

/**
 * Starts a unified focus session from the first-website initialization overlay
 * (preventing duplicate sessions across concurrent tabs and syncing Deep Work state + history).
 */
export async function startGuardianSessionInBackground(
  goal: string,
  durationMinutes: number,
  strictMode: boolean,
  originTabId?: number,
  options?: { replaceExisting?: boolean }
): Promise<GuardianGoalSession> {
  if (startSessionPromise) {
    return startSessionPromise;
  }

  startSessionPromise = (async () => {
    const now = Date.now();
    const state = await getGuardianStorageState();
    const { activeSession } = resolveEffectiveSession(
      state.session,
      state.focusSession,
      state.settings,
      now
    );

    // Prevent duplicate sessions if another tab submitted right before us
    if (activeSession && !options?.replaceExisting) {
      broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
      return activeSession;
    }

    const clampedMinutes = Math.max(1, Math.min(360, Math.round(Number(durationMinutes) || 45)));
    const durationSec = clampedMinutes * 60;
    const endsAt = now + durationSec * 1000;
    const sessionId = options?.replaceExisting && activeSession ? activeSession.id : `gs_${now}`;
    const session: GuardianGoalSession = {
      id: sessionId,
      goal: goal.trim(),
      durationMinutes: clampedMinutes,
      startedAt: options?.replaceExisting && activeSession ? activeSession.startedAt : now,
      endsAt,
      strictMode: Boolean(strictMode),
      isActive: true,
      breakUntil: null,
    };

    const syncedFocusSession: FocusSession = {
      isActive: true,
      startTime: session.startedAt,
      endTime: endsAt,
      duration: durationSec,
      remainingTime: durationSec,
      mode: 'Focus',
      isBreak: false,
      sessionId: session.id,
      task: session.goal,
      strictMode: session.strictMode,
    };

    const shouldUpdateSettings =
      Boolean(strictMode) ||
      (Boolean(options?.replaceExisting) && Boolean(state.settings?.strictMode) !== Boolean(strictMode));
    const nextSettings = shouldUpdateSettings
      ? { ...(state.settings || {}), strictMode: Boolean(strictMode) }
      : state.settings;

    await clearAllGuardianRecheckAlarms();
    resetAI1FailureTracking(true);

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.GUARDIAN_SESSION]: session,
        [STORAGE_KEYS.GUARDIAN_VERDICTS]: { [session.id]: {} },
        [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null,
        [STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING]: null,
        [STORAGE_KEYS.FOCUS_SESSION]: syncedFocusSession,
        [STORAGE_KEYS.IS_FOCUS_MODE_ON]: true,
        isFocusModeActive: true,
        ...(shouldUpdateSettings ? { [STORAGE_KEYS.SETTINGS]: nextSettings } : {}),
      });
    }

    if (shouldUpdateSettings) {
      try {
        await dbService.saveSettings(nextSettings);
      } catch {
        // Ignore IDB errors in non-browser unit test contexts
      }
    }

    // Seed initial FocusHistory record so Deep Work statistics stay unified
    try {
      await dbService.saveFocusHistory({
        id: session.id,
        startTime: session.startedAt,
        duration: 0,
        targetDuration: durationSec,
        mode: 'Focus',
        completed: false,
        task: session.goal,
      });
    } catch {
      // Ignore IDB errors in non-browser unit test contexts
    }

    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      chrome.alarms.create(ALARMS.GUARDIAN_PERIODIC_CHECK, {
        delayInMinutes: PERIODIC_CHECK_MINUTES,
        periodInMinutes: PERIODIC_CHECK_MINUTES,
      });
      chrome.alarms.create(ALARMS.GUARDIAN_SESSION_END, {
        when: endsAt,
      });
    }

    // Dismiss invite/goal/completion overlays on ALL tabs & evaluate the current/origin tab
    void prewarmFocusDecisionModel(
      normalizeInferencePreference(nextSettings?.aiInferenceMode),
      { includeGoalValidation: false }
    );
    await clearCardOwnership();
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_COMPLETION_CARD' });

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const evalTab = async (targetId: number) => {
        const ctx = await requestQuickTabContextSafe(targetId);
        if (ctx?.url) {
          void evaluateTabForGuardian(targetId, ctx, true);
        }
      };

      if (originTabId !== undefined) {
        void evalTab(originTabId);
      } else {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs[0]?.id !== undefined) {
            void evalTab(tabs[0].id);
          }
        });
      }
    }

    return session;
  })();

  try {
    return await startSessionPromise;
  } finally {
    startSessionPromise = null;
  }
}

/**
 * Cleanly deactivates Guardian AI state, clears alarms, and removes AI overlays across tabs.
 */
export async function deactivateGuardianSessionState(options?: {
  clearBreak?: boolean;
  breakUntil?: number | null;
}) {
  const state = await getGuardianStorageState();
  const clearBreak = options?.clearBreak ?? true;
  const breakUntil = clearBreak ? null : (options?.breakUntil ?? state.session?.breakUntil ?? null);

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const patch: Record<string, any> = {
      [STORAGE_KEYS.IS_FOCUS_MODE_ON]: false,
      isFocusModeActive: false,
    };
    if (state.session) {
      patch[STORAGE_KEYS.GUARDIAN_SESSION] = {
        ...state.session,
        isActive: false,
        breakUntil,
      };
    }
    if (
      state.focusSession?.isActive &&
      !state.focusSession?.isBreak &&
      (clearBreak || (state.focusSession.endTime && Date.now() >= state.focusSession.endTime))
    ) {
      patch[STORAGE_KEYS.FOCUS_SESSION] = {
        ...state.focusSession,
        isActive: false,
        endTime: null,
        remainingTime: state.focusSession.duration,
        isBreak: false,
      };
    }
    await chrome.storage.local.set(patch);
  }

  if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
    await chrome.alarms.clear(ALARMS.GUARDIAN_PERIODIC_CHECK).catch(() => {});
    await chrome.alarms.clear(ALARMS.GUARDIAN_SESSION_END).catch(() => {});
  }
  await clearAllGuardianRecheckAlarms();
  resetAI1FailureTracking(true);

  await clearCardOwnership();
  broadcastTabsMessage({ type: 'GUARDIAN_CLEAR_BLOCK' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
}

/**
 * Synchronizes Guardian AI state when `focusSession` is started, paused, reset,
 * transitioned to break, or completed from Deep Work or `FOCUS_TIMER`.
 */
export async function syncGuardianFromFocusSessionChange(
  oldSession: FocusSession | null | undefined,
  newSession: FocusSession | null | undefined
) {
  const startedWork = Boolean(newSession?.isActive && !newSession.isBreak && !oldSession?.isActive);
  const enteredBreak = Boolean(newSession?.isActive && newSession.isBreak && !oldSession?.isBreak);
  const endedOrPaused = Boolean(!newSession?.isActive && oldSession?.isActive);

  if (startedWork && newSession) {
    const state = await getGuardianStorageState();
    const alreadySynced = Boolean(
      state.session?.isActive &&
        newSession.sessionId &&
        state.session.id === newSession.sessionId
    );
    if (!alreadySynced) {
      const now = Date.now();
      const durationSec = Math.max(60, newSession.duration || 25 * 60);
      const endsAt = newSession.endTime || now + Math.max(1, newSession.remainingTime || durationSec) * 1000;
      const gSession: GuardianGoalSession = {
        id: newSession.sessionId || `fs_${newSession.startTime || now}`,
        goal: (newSession.task || '').trim() || 'Deep Work Focus',
        durationMinutes: Math.max(1, Math.round(durationSec / 60)),
        startedAt: newSession.startTime || now,
        endsAt,
        strictMode: Boolean(newSession.strictMode ?? state.settings?.strictMode),
        isActive: true,
        breakUntil: null,
      };
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({
          [STORAGE_KEYS.GUARDIAN_SESSION]: gSession,
          [STORAGE_KEYS.GUARDIAN_VERDICTS]: { [gSession.id]: {} },
          [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null,
          [STORAGE_KEYS.IS_FOCUS_MODE_ON]: true,
          isFocusModeActive: true,
        });
      }
      if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
        chrome.alarms.create(ALARMS.GUARDIAN_PERIODIC_CHECK, {
          delayInMinutes: PERIODIC_CHECK_MINUTES,
          periodInMinutes: PERIODIC_CHECK_MINUTES,
        });
        chrome.alarms.create(ALARMS.GUARDIAN_SESSION_END, {
          when: endsAt,
        });
      }
      broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
      resetAI1FailureTracking(true);
      void prewarmFocusDecisionModel(
        normalizeInferencePreference(state.settings?.aiInferenceMode),
        { includeGoalValidation: false }
      );
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const active = tabs[0];
          if (active?.id !== undefined) {
            void requestQuickTabContextSafe(active.id).then((ctx) => {
              if (ctx?.url) {
                void evaluateTabForGuardian(active.id!, ctx, true);
              }
            });
          }
        });
      }
    }
    return;
  }

  if (enteredBreak && newSession) {
    await deactivateGuardianSessionState({
      clearBreak: false,
      breakUntil: newSession.endTime || Date.now() + 5 * 60_000,
    });
    return;
  }

  if (endedOrPaused) {
    await deactivateGuardianSessionState({ clearBreak: true });
  }
}

export function handleTabNavigatedForGuardian(tabId: number, newUrl?: string) {
  const domain = newUrl ? getDomainFromUrl(newUrl) || '' : '';
  const urlKey = newUrl ? normalizeGuardianUrl(newUrl, domain) : '';
  const current = tabEvalState.get(tabId);
  if (!current || current.urlKey !== urlKey) {
    nextTabSeq(tabId, urlKey);
    abortActiveTabEval(tabId);
    tabConfirmedBlockUrlKey.delete(tabId);
    clearTabRetryState(tabId);
    void clearTabRecheckAlarm(tabId);
  }
}

export function handleTabClosedForGuardian(tabId: number) {
  tabEvalState.delete(tabId);
  abortActiveTabEval(tabId);
  tabConfirmedBlockUrlKey.delete(tabId);
  clearTabRetryState(tabId);
  if (activeCardOwnerTabId === tabId) {
    void setActiveCardOwnerTabId(null);
  }
  void clearTabRecheckAlarm(tabId);
}

/**
 * Prepares the structured AI1 -> AI2 handoff payload when the user appeals a `2` (BLOCK) decision,
 * opens the side panel, and directs it to the Guardian AI tab without starting any AI2 chat call.
 */
export async function handleOpenGuardianAppeal(
  payload: {
    url?: string;
    domain?: string;
    title?: string;
    snippet?: string;
    verdict?: GuardianVerdictCode;
    reason?: string;
  },
  sender?: { tabId?: number; windowId?: number },
  options?: { skipSidePanelOpen?: boolean; autoTriggered?: boolean }
): Promise<GuardianAppealContext> {
  const state = await getGuardianStorageState();
  const now = Date.now();
  const { activeSession } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    now
  );

  const endsAt = activeSession?.endsAt || state.focusSession?.endTime || undefined;
  const remainingMinutes = endsAt
    ? Math.max(0, Math.ceil((endsAt - now) / 60_000))
    : undefined;

  const targetSessionId = activeSession?.id || state.session?.id;
  const targetUrl = payload.url || '';
  const targetDomain = payload.domain || getDomainFromUrl(targetUrl) || '';
  const targetUrlKey = normalizeGuardianUrl(targetUrl, targetDomain);
  const existingPending = state.pendingAppeal;
  const sameRecentAppeal = Boolean(
    existingPending &&
      existingPending.sessionId === targetSessionId &&
      normalizeGuardianUrl(existingPending.url || '', existingPending.domain || '') === targetUrlKey &&
      now - Number(existingPending.requestedAt || 0) < 600_000
  );

  const appealPayload: GuardianAppealContext = {
    sessionId: targetSessionId,
    goal: activeSession?.goal || state.session?.goal || state.focusSession?.task || '',
    remainingMinutes,
    endsAt,
    strictMode: Boolean(
      activeSession?.strictMode ?? state.focusSession?.strictMode ?? state.settings?.strictMode
    ),
    url: targetUrl,
    domain: targetDomain,
    title: payload.title || existingPending?.title || '',
    snippet: payload.snippet || existingPending?.snippet || '',
    verdict: 2 as GuardianVerdictCode,
    reason: payload.reason || existingPending?.reason || '',
    requestedAt: sameRecentAppeal && existingPending ? existingPending.requestedAt : now,
    autoTriggered: Boolean(options?.autoTriggered ?? (sameRecentAppeal ? existingPending?.autoTriggered : false)),
  };

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: appealPayload,
    });
  }

  if (!options?.skipSidePanelOpen) {
    await openGuardianSidePanel(sender?.tabId, sender?.windowId);
  }

  void guardianAIService.prewarmAppealSession(
    normalizeInferencePreference(state.settings?.aiInferenceMode)
  );

  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    chrome.runtime.sendMessage(
      { type: 'NAVIGATE_GUARDIAN_APPEAL', appeal: appealPayload },
      () => {
        void chrome.runtime?.lastError;
      }
    );
  }

  return appealPayload;
}

export async function applyGuardianOverrideInBackground(payload: {
  domain: string;
  url?: string;
  allow: boolean;
  durationMinutes?: number;
  reason?: string;
  scope?: 'domain' | 'url';
}): Promise<{ ok: boolean; error?: string }> {
  const state = await getGuardianStorageState();
  const { activeSession } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    Date.now()
  );
  const session = activeSession || state.session;
  if (!session) {
    return {
      ok: false,
      error: 'No active focus session. Start a focus session first before allowing or blocking a site for a session.',
    };
  }

  const expiresAt = payload.durationMinutes ? Date.now() + payload.durationMinutes * 60_000 : undefined;
  const verdict: GuardianVerdictCode = payload.allow ? 0 : 2;
  const isUrlScoped = payload.scope === 'url' && Boolean(payload.url);
  const targetUrlKey = payload.url ? normalizeGuardianUrl(payload.url, payload.domain) : '';

  const domainKey = `domain::${payload.domain.toLowerCase()}`;
  const overrideRecord: GuardianDecisionRecord = {
    urlKey: isUrlScoped ? targetUrlKey : domainKey,
    domain: payload.domain,
    url: payload.url || `https://${payload.domain}`,
    title: payload.domain,
    verdict,
    source: 'override',
    decidedAt: Date.now(),
    expiresAt,
    reason: payload.reason,
  };

  let nextVerdicts = storeCachedDecision(state.verdicts, session.id, overrideRecord);
  if (!isUrlScoped && targetUrlKey) {
    nextVerdicts = storeCachedDecision(nextVerdicts, session.id, {
      ...overrideRecord,
      urlKey: targetUrlKey,
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_VERDICTS]: nextVerdicts,
      ...(payload.allow ? { [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null } : {}),
    });
  }

  if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
    try {
      const tabs = await chrome.tabs.query({});
      await Promise.all(
        tabs.map(async (tab) => {
          if (!tab.id || !tab.url) return;
          const tabDomain = getDomainFromUrl(tab.url);
          if (!tabDomain || !isDomainMatch(payload.domain, tabDomain)) return;
          const tabUrlKey = normalizeGuardianUrl(tab.url, tabDomain);
          if (isUrlScoped && tabUrlKey !== targetUrlKey) return;

          nextTabSeq(tab.id, tabUrlKey);
          abortActiveTabEval(tab.id);
          clearTabRetryState(tab.id);
          await clearTabRecheckAlarm(tab.id);
          if (payload.allow) {
            tabConfirmedBlockUrlKey.delete(tab.id);
            sendTabMessageSafe(tab.id, { type: 'GUARDIAN_CLEAR_BLOCK' });
          } else {
            tabConfirmedBlockUrlKey.set(tab.id, tabUrlKey);
            await sendOverlayMessage(tab.id, ['blockscreen'], {
              type: 'GUARDIAN_SHOW_BLOCK',
              verdict: 2,
              goal: session.goal,
              reason: payload.reason || 'Blocked by Guardian AI for this focus session.',
              targetUrl: tab.url,
              strictMode: Boolean(session.strictMode),
            });
          }
        })
      );
    } catch {
      // Ignore tab broadcast errors
    }
  }

  return { ok: true };
}

export async function extendGuardianSessionInBackground(
  additionalMinutes: number
): Promise<GuardianGoalSession | null> {
  const state = await getGuardianStorageState();
  const now = Date.now();
  const { activeSession } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    now
  );
  const pending = state.completedPending;
  const mins = Math.max(1, Math.min(180, Math.round(additionalMinutes)));
  const addMs = mins * 60_000;

  let nextGuardian: GuardianGoalSession;
  let nextFocus: FocusSession;

  if (activeSession) {
    const newEndsAt = Math.max(now, activeSession.endsAt) + addMs;
    const newDurationMinutes = Math.max(1, activeSession.durationMinutes + mins);
    nextGuardian = {
      ...activeSession,
      endsAt: newEndsAt,
      durationMinutes: newDurationMinutes,
      isActive: true,
      breakUntil: null,
    };
    const baseFocus = state.focusSession;
    nextFocus = {
      isActive: true,
      startTime: baseFocus?.startTime || activeSession.startedAt,
      endTime: newEndsAt,
      duration: (baseFocus?.duration || activeSession.durationMinutes * 60) + mins * 60,
      remainingTime: Math.max(1, Math.round((newEndsAt - now) / 1000)),
      mode: baseFocus?.mode || 'Focus',
      isBreak: false,
      sessionId: baseFocus?.sessionId || activeSession.id,
      task: activeSession.goal,
      taskId: baseFocus?.taskId,
      strictMode: activeSession.strictMode,
    };
  } else if (pending) {
    const newEndsAt = now + addMs;
    const newDurationMinutes = Math.max(1, pending.durationMinutes + mins);
    nextGuardian = {
      id: pending.sessionId,
      goal: pending.goal,
      startedAt: pending.startedAt,
      endsAt: newEndsAt,
      durationMinutes: newDurationMinutes,
      strictMode: pending.strictMode,
      isActive: true,
      breakUntil: null,
    };
    const baseFocus = state.focusSession;
    nextFocus = {
      isActive: true,
      startTime: pending.startedAt,
      endTime: newEndsAt,
      duration: newDurationMinutes * 60,
      remainingTime: Math.max(1, Math.round((newEndsAt - now) / 1000)),
      mode: baseFocus?.mode || 'Focus',
      isBreak: false,
      sessionId: pending.sessionId,
      task: pending.goal,
      taskId: baseFocus?.taskId,
      strictMode: pending.strictMode,
    };
    try {
      await dbService.saveFocusHistory({
        id: pending.sessionId,
        startTime: pending.startedAt,
        duration: Math.round((pending.completedAt - pending.startedAt) / 1000),
        targetDuration: newDurationMinutes * 60,
        mode: nextFocus.mode,
        completed: false,
        task: pending.goal,
        taskId: baseFocus?.taskId,
      });
    } catch {
      // Ignore IDB errors in non-browser contexts
    }
  } else {
    return null;
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_SESSION]: nextGuardian,
      [STORAGE_KEYS.FOCUS_SESSION]: nextFocus,
      [STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING]: null,
      [STORAGE_KEYS.IS_FOCUS_MODE_ON]: true,
      isFocusModeActive: true,
    });
  }

  if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
    await chrome.alarms.clear(ALARMS.GUARDIAN_SESSION_END).catch(() => {});
    await chrome.alarms.clear(ALARMS.FOCUS_TIMER).catch(() => {});
    chrome.alarms.create(ALARMS.GUARDIAN_SESSION_END, { when: nextGuardian.endsAt });
    chrome.alarms.create(ALARMS.FOCUS_TIMER, { when: nextGuardian.endsAt });
    chrome.alarms.create(ALARMS.GUARDIAN_PERIODIC_CHECK, {
      delayInMinutes: PERIODIC_CHECK_MINUTES,
      periodInMinutes: PERIODIC_CHECK_MINUTES,
    });
  }

  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_FOCUS_INVITE' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });

  return nextGuardian;
}

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function getBestActiveEligibleTabId(): Promise<number | undefined> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return undefined;
  try {
    const lastWindowTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const candidate = lastWindowTabs[0];
    if (candidate?.id !== undefined && isEligibleWebUrl(candidate.url)) {
      if (await isWindowFocusedSafe(candidate.windowId)) {
        return candidate.id;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function handleActiveFocusChangeForGuardian(
  targetTabId?: number,
  isWindowBlurred: boolean = false
): Promise<void> {
  if (isWindowBlurred || targetTabId === undefined) {
    await clearCardOwnership();
    return;
  }

  await clearCardOwnership(targetTabId);

  if (typeof chrome === 'undefined' || !chrome.tabs?.get) return;
  try {
    const tab = await chrome.tabs.get(targetTabId);
    if (!tab?.url || !isEligibleWebUrl(tab.url)) {
      await clearCardOwnership();
      return;
    }

    if (chrome.tabs.sendMessage) {
      const ctx = await requestQuickTabContextSafe(targetTabId);
      if (ctx?.url) {
        if (ctx.isDocumentLoading) {
          return;
        }
        void evaluateTabForGuardian(targetTabId, ctx);
      } else if (tab.status !== 'loading') {
        // Fallback for already-loaded tabs whose content script couldn't be injected;
        // loading tabs will trigger DOMContentLoaded -> EVALUATE_TAB_GUARDIAN with full metadata.
        void evaluateTabForGuardian(targetTabId, {
          url: tab.url!,
          domain: getDomainFromUrl(tab.url!) || '',
          title: tab.title || '',
        });
      }
    }
  } catch {
    // Tab closed or unavailable
  }
}

/**
 * Transitions a finished work session into the `completedPending` state,
 * saves history, pauses blocking, and injects the Extend/Finish card into the active tab.
 */
export async function completeGuardianSessionToPending(options?: {
  showCardOnActiveTab?: boolean;
}): Promise<GuardianCompletedPending | null> {
  if (completeSessionPromise) {
    return completeSessionPromise;
  }

  completeSessionPromise = (async () => {
    const state = await getGuardianStorageState();
    const now = Date.now();

    const gs = state.session;
    const fs = state.focusSession;

    // Determine the work session that just completed
    const isFocusBreak = Boolean(fs?.isActive && fs?.isBreak);
    if (isFocusBreak) return null;

    const sessionId =
      (gs?.isActive ? gs.id : undefined) ||
      (fs?.isActive && !fs.isBreak ? fs.sessionId || `fs_${fs.startTime || now}` : undefined);

    if (!sessionId) {
      return state.completedPending || null;
    }

    if (state.completedPending?.sessionId === sessionId) {
      return state.completedPending;
    }

    const goal =
      (gs?.isActive ? gs.goal : undefined) ||
      (fs?.task || '').trim() ||
      gs?.goal ||
      'Focus Session';
    const startedAt =
      (gs?.isActive ? gs.startedAt : undefined) || fs?.startTime || now - 25 * 60_000;
    const durationMinutes = Math.max(
      1,
      gs?.durationMinutes || Math.round((fs?.duration || 25 * 60) / 60)
    );
    const durationSec = Math.max(60, fs?.duration || durationMinutes * 60);
    const strictMode = Boolean(gs?.strictMode ?? fs?.strictMode ?? state.settings?.strictMode);

    const pending: GuardianCompletedPending = {
      sessionId,
      goal,
      startedAt,
      completedAt: now,
      durationMinutes,
      strictMode,
      breakDurationSeconds: fs?.breakDuration || 5 * 60,
    };

    try {
      const historyEntry: FocusHistory = {
        id: sessionId,
        startTime: startedAt,
        duration: durationSec,
        targetDuration: durationSec,
        mode: fs?.mode || 'Focus',
        completed: true,
        task: goal,
        taskId: fs?.taskId,
      };
      await dbService.saveFocusHistory(historyEntry);
    } catch {
      // Ignore IDB errors in non-browser unit test contexts
    }

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const patch: Record<string, any> = {
        [STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING]: pending,
        [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null,
        [STORAGE_KEYS.IS_FOCUS_MODE_ON]: false,
        isFocusModeActive: false,
      };
      if (gs) {
        patch[STORAGE_KEYS.GUARDIAN_SESSION] = {
          ...gs,
          isActive: false,
          breakUntil: null,
        };
      }
      if (fs) {
        patch[STORAGE_KEYS.FOCUS_SESSION] = {
          ...fs,
          isActive: false,
          endTime: null,
          remainingTime: 0,
          isBreak: false,
        };
      }
      await chrome.storage.local.set(patch);
    }

    if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
      await chrome.alarms.clear(ALARMS.GUARDIAN_PERIODIC_CHECK).catch(() => {});
      await chrome.alarms.clear(ALARMS.GUARDIAN_SESSION_END).catch(() => {});
      await chrome.alarms.clear(ALARMS.FOCUS_TIMER).catch(() => {});
      await chrome.alarms.clear('focus-ending-soon').catch(() => {});
    }
    await clearAllGuardianRecheckAlarms();
    resetAI1FailureTracking(true);

    await clearCardOwnership();
    broadcastTabsMessage({ type: 'GUARDIAN_CLEAR_BLOCK' });
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_FOCUS_INVITE' });

    if (options?.showCardOnActiveTab !== false) {
      const activeTabId = await getBestActiveEligibleTabId();
      if (activeTabId !== undefined) {
        await showCompletionCardOnSingleTab(activeTabId, pending);
      }
    }

    return pending;
  })();

  try {
    return await completeSessionPromise;
  } finally {
    completeSessionPromise = null;
  }
}

export async function computeCelebrationStats(
  goal: string,
  durationMinutes: number,
  now: number = Date.now()
): Promise<GuardianCelebrationStats> {
  let history: FocusHistory[] = [];
  try {
    history = await dbService.getFocusHistory();
  } catch {
    history = [];
  }

  const todayKey = toLocalDateKey(now);
  const completedEntries = history.filter((h) => Boolean(h.completed));
  const completedDayKeys = new Set<string>([todayKey]);
  let todaySessions = 0;
  let todaySeconds = 0;

  for (const item of completedEntries) {
    const startTs = Number(item.startTime) || now;
    const dayKey = toLocalDateKey(startTs);
    completedDayKeys.add(dayKey);
    if (dayKey === todayKey) {
      todaySessions += 1;
      todaySeconds += Math.max(0, Number(item.duration) || Number(item.targetDuration) || 0);
    }
  }

  let streakDays = 0;
  const cursor = new Date(now);
  while (completedDayKeys.has(toLocalDateKey(cursor.getTime()))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return {
    goal: goal || 'Focus Session',
    durationMinutes: Math.max(1, Math.round(durationMinutes)),
    sessionsToday: Math.max(1, todaySessions),
    streakDays: Math.max(1, streakDays),
    totalMinutesToday: Math.max(Math.round(durationMinutes), Math.round(todaySeconds / 60)),
  };
}

export async function finishCompletedSessionInBackground(
  originTabId?: number
): Promise<GuardianCelebrationStats | null> {
  const state = await getGuardianStorageState();
  const pending = state.completedPending;

  const goal = pending?.goal || state.session?.goal || state.focusSession?.task || 'Focus Session';
  const durationMinutes = pending?.durationMinutes || state.session?.durationMinutes || 25;

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING]: null,
    });
  }

  await clearCardOwnership();
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_COMPLETION_CARD' });

  const stats = await computeCelebrationStats(goal, durationMinutes);
  const targetTabId =
    originTabId !== undefined ? originTabId : await getBestActiveEligibleTabId();

  if (targetTabId !== undefined) {
    await sendOverlayMessage(targetTabId, ['celebration'], {
      type: 'GUARDIAN_SHOW_CELEBRATION',
      stats,
      defaultStrictMode: Boolean(state.settings?.strictMode),
    });
  }

  return stats;
}

export async function dismissPendingCompletionInBackground(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_COMPLETED_PENDING]: null,
    });
  }
  await clearCardOwnership();
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_COMPLETION_CARD' });
}

/**
 * Restores active focus session alarms/state on browser startup or service-worker wake
 * so focus sessions survive tab navigation and browser restarts.
 */
export async function restoreGuardianStateOnStartup(isBrowserStartup: boolean = false) {
  if (isBrowserStartup) {
    fallbackSessionPromptDismissed = false;
  }

  const state = await getGuardianStorageState();
  const now = Date.now();
  const { activeSession, isOnBreak, wasExpired } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    now
  );

  if (activeSession && !isOnBreak) {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const remainingSec = Math.max(1, Math.round((activeSession.endsAt - now) / 1000));
      const nextFocus: FocusSession = {
        isActive: true,
        startTime: state.focusSession?.startTime || activeSession.startedAt,
        endTime: activeSession.endsAt,
        duration: state.focusSession?.duration || activeSession.durationMinutes * 60,
        remainingTime: remainingSec,
        mode: state.focusSession?.mode || 'Focus',
        isBreak: false,
        sessionId: state.focusSession?.sessionId || activeSession.id,
        task: activeSession.goal,
        taskId: state.focusSession?.taskId,
        strictMode: activeSession.strictMode,
      };
      await chrome.storage.local.set({
        [STORAGE_KEYS.GUARDIAN_SESSION]: activeSession,
        [STORAGE_KEYS.FOCUS_SESSION]: nextFocus,
        [STORAGE_KEYS.IS_FOCUS_MODE_ON]: true,
        isFocusModeActive: true,
      });
    }

    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      chrome.alarms.create(ALARMS.GUARDIAN_SESSION_END, { when: activeSession.endsAt });
      chrome.alarms.create(ALARMS.FOCUS_TIMER, { when: activeSession.endsAt });
      chrome.alarms.get(ALARMS.GUARDIAN_PERIODIC_CHECK, (existing) => {
        if (!existing) {
          chrome.alarms.create(ALARMS.GUARDIAN_PERIODIC_CHECK, {
            delayInMinutes: PERIODIC_CHECK_MINUTES,
            periodInMinutes: PERIODIC_CHECK_MINUTES,
          });
        }
      });
    }
    void prewarmFocusDecisionModel(
      normalizeInferencePreference(state.settings?.aiInferenceMode),
      { includeGoalValidation: false }
    );
    return;
  }

  if (wasExpired) {
    const expiredAt = state.session?.endsAt || state.focusSession?.endTime || now;
    if (now - expiredAt < 2 * 60 * 60_000) {
      await completeGuardianSessionToPending({ showCardOnActiveTab: true });
    } else {
      await completeGuardianSessionToPending({ showCardOnActiveTab: false });
      await dismissPendingCompletionInBackground();
    }
  }
}

export async function updateGuardianGoalInBackground(
  newGoal: string
): Promise<GuardianGoalSession | null> {
  const cleanedGoal = newGoal.trim().slice(0, 200);
  if (!cleanedGoal) return null;

  const state = await getGuardianStorageState();
  const now = Date.now();
  const { activeSession } = resolveEffectiveSession(
    state.session,
    state.focusSession,
    state.settings,
    now
  );
  if (!activeSession) return null;

  const nextGuardian: GuardianGoalSession = {
    ...activeSession,
    goal: cleanedGoal,
  };

  const baseFocus = state.focusSession;
  const nextFocus: FocusSession = {
    isActive: true,
    startTime: baseFocus?.startTime || activeSession.startedAt,
    endTime: activeSession.endsAt,
    duration: baseFocus?.duration || activeSession.durationMinutes * 60,
    remainingTime: Math.max(1, Math.round((activeSession.endsAt - now) / 1000)),
    mode: baseFocus?.mode || 'Focus',
    isBreak: false,
    sessionId: baseFocus?.sessionId || activeSession.id,
    task: cleanedGoal,
    taskId: baseFocus?.taskId,
    strictMode: activeSession.strictMode,
  };

  // Clear cached verdicts for this session because the focus goal changed
  const nextVerdicts = { ...state.verdicts, [activeSession.id]: {} };
  await clearAllGuardianRecheckAlarms();
  resetAI1FailureTracking(false);

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_SESSION]: nextGuardian,
      [STORAGE_KEYS.FOCUS_SESSION]: nextFocus,
      [STORAGE_KEYS.GUARDIAN_VERDICTS]: nextVerdicts,
    });
  }

  if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const active = tabs[0];
      if (active?.id !== undefined) {
        void requestQuickTabContextSafe(active.id).then((ctx) => {
          if (ctx?.url) {
            void evaluateTabForGuardian(active.id!, ctx, true);
          }
        });
      }
    });
  }

  return nextGuardian;
}

export async function grantGuardianBreakInBackground(minutes: number): Promise<number> {
  const mins = Math.max(1, Math.min(45, Number(minutes) || 10));
  const breakUntil = Date.now() + mins * 60_000;
  const { session } = await getGuardianStorageState();
  const nextSession: GuardianGoalSession = session
    ? { ...session, breakUntil }
    : {
        id: `break_${Date.now()}`,
        goal: 'Controlled Break',
        durationMinutes: mins,
        startedAt: Date.now(),
        endsAt: breakUntil,
        strictMode: false,
        isActive: false,
        breakUntil,
      };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_SESSION]: nextSession,
      [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null,
    });
  }
  await clearCardOwnership();
  resetAI1FailureTracking(false);
  broadcastTabsMessage({ type: 'GUARDIAN_CLEAR_BLOCK' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
  return breakUntil;
}

