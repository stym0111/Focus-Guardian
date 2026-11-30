import { ALARMS, STORAGE_KEYS } from '../constants';
import { getDomainFromUrl, isDomainMatch } from '../lib/utils';
import { dbService } from '../services/db';
import {
  computeContentFingerprint,
  evaluateFocusDecision,
  isEligibleWebUrl,
  normalizeGuardianUrl,
  type AIGenerateFn,
} from '../ai/focusDecision';
import {
  lookupCachedDecision,
  storeCachedDecision,
  type SessionVerdictsMap,
} from './decisionCache';
import type {
  FocusSession,
  GuardianAppealContext,
  GuardianDecisionRecord,
  GuardianGoalSession,
  GuardianVerdictCode,
} from '../types';

export const GUARDIAN_RECHECK_PREFIX = 'guardian-recheck::';
export const PERIODIC_CHECK_MINUTES = 18;
export const WAIT_AND_WATCH_MINUTES = 2;

export interface TabContextPayload {
  url: string;
  domain?: string;
  title?: string;
  snippet?: string;
}

interface TabEvalState {
  seq: number;
  urlKey: string;
}

const tabEvalState = new Map<number, TabEvalState>();
const inFlightKeys = new Set<string>();
let startSessionPromise: Promise<GuardianGoalSession> | null = null;

function nextTabSeq(tabId: number, urlKey: string): number {
  const prev = tabEvalState.get(tabId)?.seq || 0;
  const next = prev + 1;
  tabEvalState.set(tabId, { seq: next, urlKey });
  return next;
}

export function resetGuardianRuntimeStateForTests() {
  tabEvalState.clear();
  inFlightKeys.clear();
  startSessionPromise = null;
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
  if (typeof chrome === 'undefined' || !chrome.alarms?.clear) return;
  try {
    await chrome.alarms.clear(`${GUARDIAN_RECHECK_PREFIX}${tabId}`);
  } catch {
    // Ignore
  }
}

export async function clearAllGuardianRecheckAlarms() {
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
  settings: any;
}> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { session: null, focusSession: null, verdicts: {}, settings: {} };
  }
  const res = await chrome.storage.local.get([
    STORAGE_KEYS.GUARDIAN_SESSION,
    STORAGE_KEYS.FOCUS_SESSION,
    STORAGE_KEYS.GUARDIAN_VERDICTS,
    STORAGE_KEYS.SETTINGS,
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
    settings,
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

/**
 * Evaluates a tab against the active focus session via AI1, enforcing session-scoped
 * caching, content-fingerprint checks, Wait & Watch alarms, and navigation race guards.
 */
export async function evaluateTabForGuardian(
  tabId: number,
  ctx: TabContextPayload,
  forceRecheck: boolean = false,
  options?: { generateFn?: AIGenerateFn }
) {
  if (!isEligibleWebUrl(ctx.url)) {
    return;
  }

  const domain = ctx.domain || getDomainFromUrl(ctx.url) || '';
  if (!domain) return;

  const urlKey = normalizeGuardianUrl(ctx.url, domain);
  const title = (ctx.title || '').replace(/\s+/g, ' ').trim();
  const snippet = (ctx.snippet || '').replace(/\s+/g, ' ').trim();
  const contentFingerprint = computeContentFingerprint(title, snippet);

  const now = Date.now();

  const { session: storedGuardian, focusSession, verdicts, settings } =
    await getGuardianStorageState();

  const { activeSession, isOnBreak, wasExpired } = resolveEffectiveSession(
    storedGuardian,
    focusSession,
    settings,
    now
  );

  // If session expired cleanly without alarm firing yet, deactivate cleanly
  if (wasExpired) {
    await deactivateGuardianSessionState({ clearBreak: false });
  }

  // Active break -> supersede any older eval and never block or prompt
  if (isOnBreak) {
    nextTabSeq(tabId, urlKey);
    await clearTabRecheckAlarm(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    return;
  }

  // No active focus session -> supersede any older eval and show Session Initialization overlay
  if (!activeSession) {
    nextTabSeq(tabId, urlKey);
    await clearTabRecheckAlarm(tabId);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    sendTabMessageSafe(tabId, {
      type: 'GUARDIAN_SHOW_GOAL_PROMPT',
      reasonText: 'Define one clear task. Be specific about what you want to accomplish.',
      defaultStrictMode: Boolean(settings?.strictMode),
    });
    return;
  }

  // Session is active -> ensure initialization prompt is dismissed on this tab
  sendTabMessageSafe(tabId, { type: 'GUARDIAN_HIDE_GOAL_PROMPT' });

  // Check session-scoped cache (keyed by session + urlKey + contentFingerprint)
  const cached = lookupCachedDecision(
    verdicts,
    activeSession.id,
    urlKey,
    domain,
    contentFingerprint,
    now,
    forceRecheck
  );

  if (cached) {
    nextTabSeq(tabId, urlKey);
    await clearTabRecheckAlarm(tabId);

    if (cached.verdict === 0) {
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
      return;
    }
    if (cached.verdict === 2 || cached.verdict === 3) {
      sendTabMessageSafe(tabId, {
        type: 'GUARDIAN_SHOW_BLOCK',
        verdict: cached.verdict,
        goal: activeSession.goal,
        reason: cached.reason,
        targetUrl: ctx.url,
      });
      return;
    }
  }

  // Deduplicate concurrent identical in-flight evaluations BEFORE advancing tab sequence
  // so duplicate triggers never self-cancel the running request's verdict.
  const inflightKey = `${tabId}::${activeSession.id}::${urlKey}::${contentFingerprint}`;
  if (inFlightKeys.has(inflightKey)) return;
  inFlightKeys.add(inflightKey);
  const mySeq = nextTabSeq(tabId, urlKey);

  try {
    const inferenceMode = settings?.aiInferenceMode || 'prefer_on_device';
    const cloudModel = settings?.aiCloudModel || 'gemini-2.5-flash-lite';

    const decision = await evaluateFocusDecision(
      {
        goal: activeSession.goal,
        domain,
        url: ctx.url,
        title,
        snippet,
      },
      {
        inferenceMode,
        cloudModel,
        generateFn: options?.generateFn,
      }
    );

    // RACE CHECK 1: Did a newer navigation/evaluation supersede this request?
    const latestSeq = tabEvalState.get(tabId);
    if (!latestSeq || latestSeq.seq !== mySeq || latestSeq.urlKey !== urlKey) {
      return;
    }

    // RACE CHECK 2: Is the browser tab still on this exact URL?
    const stillOnTabUrl = await verifyTabStillOnUrl(tabId, urlKey);
    if (!stillOnTabUrl) {
      return;
    }

    // RACE CHECK 3: Is the same focus session still active & not on break?
    const latestState = await getGuardianStorageState();
    const { activeSession: latestSession, isOnBreak: latestBreak } = resolveEffectiveSession(
      latestState.session,
      latestState.focusSession,
      latestState.settings,
      Date.now()
    );
    if (latestBreak || !latestSession || latestSession.id !== activeSession.id) {
      return;
    }

    const verdict: GuardianVerdictCode = decision.verdict;

    // Persist valid non-Wait&Watch verdicts (never persist fallback safety errors)
    if (decision.valid && verdict !== 1 && typeof chrome !== 'undefined' && chrome.storage?.local) {
      const record: GuardianDecisionRecord = {
        urlKey,
        domain,
        url: ctx.url,
        title,
        verdict,
        source: decision.source,
        decidedAt: Date.now(),
        reason: decision.reason,
        contentFingerprint,
      };
      const updatedVerdicts = storeCachedDecision(latestState.verdicts, activeSession.id, record);
      await chrome.storage.local.set({ [STORAGE_KEYS.GUARDIAN_VERDICTS]: updatedVerdicts });
    }

    // Execute Decision (0, 1, 2, 3)
    if (verdict === 0) {
      await clearTabRecheckAlarm(tabId);
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
    } else if (verdict === 1) {
      // Wait & Watch: allow provisionally and schedule a single deduplicated re-check alarm (2 min)
      sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
      await clearTabRecheckAlarm(tabId);
      if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
        chrome.alarms.create(`${GUARDIAN_RECHECK_PREFIX}${tabId}`, {
          delayInMinutes: WAIT_AND_WATCH_MINUTES,
        });
      }
    } else if (verdict === 2 || verdict === 3) {
      // 2 = Ask Justification, 3 = Block — show overlay with Appeal/Explain handoff button
      await clearTabRecheckAlarm(tabId);
      sendTabMessageSafe(tabId, {
        type: 'GUARDIAN_SHOW_BLOCK',
        verdict,
        goal: activeSession.goal,
        reason: decision.reason,
        targetUrl: ctx.url,
      });
    }
  } catch (err) {
    console.error('[Guardian] AI1 evaluation failed safely (allowing tab):', err);
    sendTabMessageSafe(tabId, { type: 'GUARDIAN_CLEAR_BLOCK' });
  } finally {
    inFlightKeys.delete(inflightKey);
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

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.GUARDIAN_SESSION]: session,
        [STORAGE_KEYS.GUARDIAN_VERDICTS]: { [session.id]: {} },
        [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null,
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

    // Dismiss initialization overlay on ALL tabs & evaluate the current/origin tab
    broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const evalTab = (targetId: number) => {
        chrome.tabs.sendMessage(targetId, { type: 'GUARDIAN_REQUEST_CONTEXT' }, (ctx) => {
          if (!chrome.runtime?.lastError && ctx?.url) {
            evaluateTabForGuardian(targetId, ctx, true);
          }
        });
      };

      if (originTabId !== undefined) {
        evalTab(originTabId);
      } else {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs[0]?.id !== undefined) {
            evalTab(tabs[0].id);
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

  broadcastTabsMessage({ type: 'GUARDIAN_CLEAR_BLOCK' });
  broadcastTabsMessage({ type: 'GUARDIAN_HIDE_GOAL_PROMPT' });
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
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const active = tabs[0];
          if (active?.id !== undefined) {
            chrome.tabs.sendMessage(active.id, { type: 'GUARDIAN_REQUEST_CONTEXT' }, (ctx) => {
              if (!chrome.runtime?.lastError && ctx?.url) {
                evaluateTabForGuardian(active.id!, ctx, true);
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
    void clearTabRecheckAlarm(tabId);
  }
}

export function handleTabClosedForGuardian(tabId: number) {
  tabEvalState.delete(tabId);
  for (const key of inFlightKeys) {
    if (key.startsWith(`${tabId}::`)) {
      inFlightKeys.delete(key);
    }
  }
  void clearTabRecheckAlarm(tabId);
}

/**
 * Prepares the structured AI1 -> AI2 handoff payload when the user appeals a `2` or `3` decision,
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
  options?: { skipSidePanelOpen?: boolean }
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

  const appealPayload: GuardianAppealContext = {
    sessionId: activeSession?.id || state.session?.id,
    goal: activeSession?.goal || state.session?.goal || state.focusSession?.task || '',
    remainingMinutes,
    endsAt,
    strictMode: Boolean(
      activeSession?.strictMode ?? state.focusSession?.strictMode ?? state.settings?.strictMode
    ),
    url: payload.url || '',
    domain: payload.domain || getDomainFromUrl(payload.url || '') || '',
    title: payload.title || '',
    snippet: payload.snippet || '',
    verdict: (payload.verdict === 2 ? 2 : 3) as GuardianVerdictCode,
    reason: payload.reason || '',
    requestedAt: now,
    autoTriggered: false,
  };

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: appealPayload,
    });
  }

  if (!options?.skipSidePanelOpen) {
    await openGuardianSidePanel(sender?.tabId, sender?.windowId);
  }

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
  const verdict: GuardianVerdictCode = payload.allow ? 0 : 3;

  const domainKey = `domain::${payload.domain.toLowerCase()}`;
  const overrideRecord: GuardianDecisionRecord = {
    urlKey: domainKey,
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
  if (payload.url) {
    const urlKey = normalizeGuardianUrl(payload.url, payload.domain);
    nextVerdicts = storeCachedDecision(nextVerdicts, session.id, {
      ...overrideRecord,
      urlKey,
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
          if (tabDomain && isDomainMatch(payload.domain, tabDomain)) {
            nextTabSeq(tab.id, normalizeGuardianUrl(tab.url, tabDomain));
            await clearTabRecheckAlarm(tab.id);
            if (payload.allow) {
              sendTabMessageSafe(tab.id, { type: 'GUARDIAN_CLEAR_BLOCK' });
            } else {
              sendTabMessageSafe(tab.id, {
                type: 'GUARDIAN_SHOW_BLOCK',
                verdict: 3,
                goal: session.goal,
                reason: payload.reason || 'Blocked by Guardian AI for this focus session.',
                targetUrl: tab.url,
              });
            }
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
  if (!activeSession) return null;

  const mins = Math.max(1, Math.min(180, Math.round(additionalMinutes)));
  const addMs = mins * 60_000;
  const newEndsAt = Math.max(now, activeSession.endsAt) + addMs;
  const newDurationMinutes = Math.max(1, activeSession.durationMinutes + mins);

  const nextGuardian: GuardianGoalSession = {
    ...activeSession,
    endsAt: newEndsAt,
    durationMinutes: newDurationMinutes,
    isActive: true,
  };

  const baseFocus = state.focusSession;
  const nextFocus: FocusSession = {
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

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.GUARDIAN_SESSION]: nextGuardian,
      [STORAGE_KEYS.FOCUS_SESSION]: nextFocus,
      [STORAGE_KEYS.IS_FOCUS_MODE_ON]: true,
      isFocusModeActive: true,
    });
  }

  if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
    await chrome.alarms.clear(ALARMS.GUARDIAN_SESSION_END).catch(() => {});
    chrome.alarms.create(ALARMS.GUARDIAN_SESSION_END, { when: newEndsAt });
  }

  return nextGuardian;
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
        chrome.tabs.sendMessage(active.id, { type: 'GUARDIAN_REQUEST_CONTEXT' }, (ctx) => {
          if (!chrome.runtime?.lastError && ctx?.url) {
            evaluateTabForGuardian(active.id!, ctx, true);
          }
        });
      }
    });
  }

  return nextGuardian;
}

