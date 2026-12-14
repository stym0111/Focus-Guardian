import { SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../constants';
import { dbService } from '../services/db';
import { isDomainMatch } from '../lib/utils';
import { auth } from '../firebase';
import type { FocusSession, GuardianAppealContext, Settings, UsageRule } from '../types';
import {
  createChatId,
  guardianAIService,
  loadPersistedThreads,
  queryChromeOpenTabsFallback,
  savePersistedThreads,
  type GuardianToolEnv,
} from '../ai/guardian';
import {
  checkOnDeviceAvailability,
  formatFriendlyAIError,
  getAIRoleConfig,
  hasWarmBaseSession,
  normalizeInferencePreference,
  type AIServiceErrorCode,
  type OnDeviceStatus,
} from '../ai';
import { prewarmFocusDecisionModel } from '../ai/focusDecision';
import { CORE_GENERAL_PROMPT } from '../ai/guardian/promptManager';
import {
  applyGuardianOverrideInBackground,
  deactivateGuardianSessionState,
  extendGuardianSessionInBackground,
  getGuardianStorageState,
  grantGuardianBreakInBackground,
  resolveEffectiveSession,
  startGuardianSessionInBackground,
  updateGuardianGoalInBackground,
} from './focusGuardian';
import type {
  ChatMessage,
  ChatThread,
  ContextAttachment,
  GuardianMode,
} from '../components/guardian/types';

export interface GuardianChatTurnPayload {
  threadsSnapshot: ChatThread[];
  activeThreadId: string;
  threadId: string;
  assistantMessageId: string;
  messagesBeforeTurn: ChatMessage[];
  rollingSummary?: string;
  rollingSummaryCursorId?: string;
  pinnedGoal?: string;
  userMessage: string;
  mode: GuardianMode;
  pendingAppeal?: GuardianAppealContext | null;
  attachment?: ContextAttachment;
}

export interface ActiveGuardianTurnState {
  threadId: string;
  messageId: string;
  startedAt: number;
}

const activeControllers = new Map<string, AbortController>();
let storageWriteChain: Promise<void> = Promise.resolve();

function emitChatEventSafe(payload: Record<string, any>) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(payload, () => {
      void chrome.runtime?.lastError;
    });
  } catch {
    // Ignore when Side Panel is closed or disconnected
  }
}

async function setSessionGenerationState(
  activeTurn: ActiveGuardianTurnState | null,
  touchActivity: boolean = true
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session?.set) return;
  try {
    const patch: Record<string, any> = {
      [SESSION_STORAGE_KEYS.GUARDIAN_CHAT_ACTIVE_TURN]: activeTurn,
    };
    if (touchActivity) {
      patch[SESSION_STORAGE_KEYS.GUARDIAN_CHAT_LAST_BG_ACTIVITY_AT] = Date.now();
    }
    await chrome.storage.session.set(patch);
  } catch {
    // Ignore session storage errors
  }
}

function enqueueThreadWrite(task: () => Promise<void>): Promise<void> {
  storageWriteChain = storageWriteChain.then(task, task).catch(() => {});
  return storageWriteChain;
}

function updateStoredThread(
  threadId: string,
  preserveStreamingId: string | null,
  updater: (thread: ChatThread) => ChatThread
): Promise<void> {
  return enqueueThreadWrite(async () => {
    const { threads, activeThreadId } = await loadPersistedThreads(preserveStreamingId);
    const updated = threads.map((t) => (t.id === threadId ? updater(t) : t));
    await savePersistedThreads(updated, activeThreadId || threadId, preserveStreamingId);
  });
}

// Uses shared formatFriendlyAIError from ../ai

async function buildBackgroundToolEnv(
  mode: GuardianMode,
  threadAppeal: GuardianAppealContext | null | undefined,
  threadId: string,
  preserveStreamingId: string | null
): Promise<{
  env: GuardianToolEnv;
  settings: Settings | null;
}> {
  const [dbSettings, guardianState, localMeta, onDeviceStatus, isIncognitoAllowed, isAdminInstalled] =
    await Promise.all([
      dbService.getSettings().catch(() => null),
      getGuardianStorageState(),
      typeof chrome !== 'undefined' && chrome.storage?.local
        ? chrome.storage.local.get(['app_language']).catch(() => ({ app_language: 'en' }))
        : Promise.resolve({ app_language: 'en' }),
      checkOnDeviceAvailability().catch(() => 'unavailable' as const),
      new Promise<boolean | undefined>((resolve) => {
        if (typeof chrome !== 'undefined' && chrome.extension?.isAllowedIncognitoAccess) {
          try {
            chrome.extension.isAllowedIncognitoAccess((allowed) => resolve(Boolean(allowed)));
          } catch {
            resolve(undefined);
          }
        } else {
          resolve(undefined);
        }
      }),
      new Promise<boolean>((resolve) => {
        if (typeof chrome !== 'undefined' && chrome.management?.getSelf) {
          try {
            chrome.management.getSelf((info) => resolve(info?.installType === 'admin'));
          } catch {
            resolve(false);
          }
        } else {
          resolve(false);
        }
      }),
    ]);

  // Memoized lazy database loaders so casual/simple messages start instantly without scanning IDB
  let sitesPromise: Promise<any[]> | null = null;
  let historyPromise: Promise<any[]> | null = null;
  let focusHistoryPromise: Promise<any[]> | null = null;
  let rulesPromise: Promise<UsageRule[]> | null = null;

  const getSitesLazy = () => {
    if (!sitesPromise) sitesPromise = dbService.getSites().catch(() => []);
    return sitesPromise;
  };
  const getHistoryLazy = () => {
    if (!historyPromise) historyPromise = dbService.getHistory().catch(() => []);
    return historyPromise;
  };
  const getFocusHistoryLazy = () => {
    if (!focusHistoryPromise) focusHistoryPromise = dbService.getFocusHistory().catch(() => []);
    return focusHistoryPromise;
  };
  const getRulesLazy = () => {
    if (!rulesPromise) rulesPromise = dbService.getRules().catch(() => []);
    return rulesPromise;
  };

  const mergedSettings = (
    dbSettings || guardianState.settings
      ? { ...(dbSettings || {}), ...(guardianState.settings || {}) }
      : null
  ) as Settings | null;

  const { activeSession } = resolveEffectiveSession(
    guardianState.session,
    guardianState.focusSession,
    mergedSettings,
    Date.now()
  );

  const effectiveAppeal = threadAppeal ?? guardianState.pendingAppeal ?? null;

  const env: GuardianToolEnv = {
    mode,
    sites: [],
    history: [],
    focusHistory: [],
    rules: [],
    getSites: getSitesLazy,
    getHistory: getHistoryLazy,
    getFocusHistory: getFocusHistoryLazy,
    getRules: getRulesLazy,
    settings: mergedSettings,
    focusSession: guardianState.focusSession,
    breakDuration: mergedSettings?.shortBreakDuration ?? guardianState.focusSession?.breakDuration ?? 5 * 60,
    language: String((localMeta as any)?.app_language || 'en'),
    user: auth?.currentUser
      ? {
          uid: auth.currentUser.uid,
          email: auth.currentUser.email,
          displayName: auth.currentUser.displayName,
        }
      : null,
    isIncognitoAllowed,
    isAdminInstalled,
    onDeviceStatus,
    guardianSession: activeSession ?? guardianState.session,
    pendingAppeal: effectiveAppeal,
    getOpenTabs: queryChromeOpenTabsFallback,
    getCategory: (domain: string) => dbService.getCategory(domain),
    updateSettings: async (patches: Partial<Settings>) => {
      const current = (await dbService.getSettings().catch(() => ({}))) || {};
      const next = { ...current, ...patches } as Settings;
      env.settings = next;
      await dbService.saveSettings(next).catch(() => {});
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const storagePatch: Record<string, any> = { [STORAGE_KEYS.SETTINGS]: next };
        if (patches.wakeHour !== undefined) storagePatch[STORAGE_KEYS.WAKE_HOUR] = next.wakeHour;
        if (patches.sleepHour !== undefined) storagePatch[STORAGE_KEYS.SLEEP_HOUR] = next.sleepHour;
        if (patches.focusAllowedSites !== undefined) {
          storagePatch[STORAGE_KEYS.FOCUS_ALLOWED_SITES] = next.focusAllowedSites;
        }
        if (patches.isBlockAllExceptEnabled !== undefined) {
          storagePatch[STORAGE_KEYS.IS_BLOCK_ALL_EXCEPT_ENABLED] = next.isBlockAllExceptEnabled;
        }
        if (patches.selectedSound !== undefined) {
          storagePatch[STORAGE_KEYS.SELECTED_SOUND] = next.selectedSound;
        }
        if (patches.isSoundEnabled !== undefined) {
          storagePatch[STORAGE_KEYS.IS_SOUND_ENABLED] = next.isSoundEnabled;
        }
        if (patches.soundVolume !== undefined) {
          storagePatch[STORAGE_KEYS.SOUND_VOLUME] = next.soundVolume;
        }
        if (patches.isVoiceEnabled !== undefined) {
          storagePatch[STORAGE_KEYS.IS_VOICE_ENABLED] = next.isVoiceEnabled;
        }
        if (patches.voiceURI !== undefined) {
          storagePatch[STORAGE_KEYS.VOICE_URI] = next.voiceURI;
        }
        await chrome.storage.local.set(storagePatch).catch(() => {});
      }
    },
    updateLanguage: async (lang: string) => {
      env.language = lang;
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ app_language: lang }).catch(() => {});
      }
    },
    updateWorkDuration: async (minutes: number) => {
      const duration = Math.max(1, Math.min(720, minutes)) * 60;
      const base: FocusSession = env.focusSession || {
        isActive: false,
        startTime: null,
        endTime: null,
        duration: 25 * 60,
        remainingTime: 25 * 60,
        mode: 'Focus',
      };
      const inProgress = base.isActive || base.remainingTime < base.duration;
      const nextSession: FocusSession = {
        ...base,
        duration,
        remainingTime: inProgress ? base.remainingTime : duration,
      };
      env.focusSession = nextSession;
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_SESSION]: nextSession }).catch(() => {});
      }
    },
    updateShortBreakDuration: async (minutes: number) => {
      const duration = Math.max(1, Math.min(720, minutes)) * 60;
      env.breakDuration = duration;
      await env.updateSettings({ shortBreakDuration: duration });
    },
    onStartGuardianSession: async (goal: string, durationMinutes: number, strictMode: boolean) => {
      await startGuardianSessionInBackground(goal, durationMinutes, strictMode);
    },
    onEndGuardianSession: async () => {
      await deactivateGuardianSessionState({ clearBreak: true });
    },
    onExtendGuardianSession: async (additionalMinutes: number) => {
      await extendGuardianSessionInBackground(additionalMinutes);
    },
    onUpdateGuardianGoal: async (newGoal: string) => {
      await updateGuardianGoalInBackground(newGoal);
      await updateStoredThread(threadId, preserveStreamingId, (t) => ({
        ...t,
        pinnedGoal: newGoal,
      }));
    },
    onGrantBreak: async (minutes: number) => {
      await grantGuardianBreakInBackground(minutes);
    },
    onOverrideSite: async (
      domain: string,
      url: string | undefined,
      allow: boolean,
      durationMinutes?: number,
      reason?: string
    ) => {
      const res = await applyGuardianOverrideInBackground({
        domain,
        url,
        allow,
        durationMinutes,
        reason,
      });
      if (res && res.ok === false) {
        throw new Error(res.error || 'Could not apply site override.');
      }
    },
    onManageSiteRule: async ({ operation, target, dailyLimitMinutes }) => {
      const rules = await dbService.getRules().catch(() => []);
      const sites = await dbService.getSites().catch(() => []);
      const normalizedTarget = target.toLowerCase();

      if (operation === 'block') {
        let quickBlocks = rules.find((r) => r.id === 'quick-blocks');
        if (!quickBlocks) {
          quickBlocks = {
            id: 'quick-blocks',
            name: 'Quick Blocks',
            isEnabled: true,
            websites: [],
            isSystem: true,
            methods: { blockNow: true },
            behavior: { showOverlay: true },
            sharedPool: false,
          };
        }
        const alreadyListed = quickBlocks.websites.some((w) => isDomainMatch(w, normalizedTarget));
        const nextWebsites = alreadyListed
          ? quickBlocks.websites
          : [...quickBlocks.websites, normalizedTarget];
        await dbService.saveRule({
          ...quickBlocks,
          isEnabled: true,
          methods: { ...(quickBlocks.methods || {}), blockNow: true },
          websites: nextWebsites,
        });
        rulesPromise = null;
        return { ok: true, message: `Added ${normalizedTarget} to permanent blocklist.` };
      }

      if (operation === 'unblock') {
        let changed = false;
        for (const r of rules) {
          if (!r.isEnabled || !r.methods?.blockNow) continue;
          const remaining = r.websites.filter(
            (w) => !isDomainMatch(w, normalizedTarget) && !isDomainMatch(normalizedTarget, w)
          );
          if (remaining.length !== r.websites.length) {
            changed = true;
            if (remaining.length === 0 && !r.isSystem) {
              await dbService.deleteRule(r.id);
            } else {
              await dbService.saveRule({ ...r, websites: remaining });
            }
          }
        }
        const sitePatches = sites
          .filter((s) => s.isPermanentlyBlocked && isDomainMatch(normalizedTarget, s.domain))
          .map((s) => ({ id: s.id, patches: { isPermanentlyBlocked: false } }));
        if (sitePatches.length > 0) {
          changed = true;
          await dbService.patchSites(sitePatches);
        }
        rulesPromise = null;
        sitesPromise = null;
        return {
          ok: true,
          message: changed
            ? `Removed permanent block for ${normalizedTarget}.`
            : `${normalizedTarget} had no permanent block rule.`,
        };
      }

      if (operation === 'set_daily_limit') {
        const limitSec = Math.max(60, Math.round((dailyLimitMinutes || 30) * 60));
        const ruleId = `guardian-limit-${normalizedTarget}`;
        const existing = rules.find((r) => r.id === ruleId);
        const dailyLimits: { [key: number]: number | null } = {
          0: limitSec,
          1: limitSec,
          2: limitSec,
          3: limitSec,
          4: limitSec,
          5: limitSec,
          6: limitSec,
        };
        const nextRule: UsageRule = existing
          ? {
              ...existing,
              isEnabled: true,
              websites: [normalizedTarget],
              methods: { ...(existing.methods || {}), dailyLimits },
            }
          : {
              id: ruleId,
              name: `Daily Limit: ${normalizedTarget}`,
              isEnabled: true,
              websites: [normalizedTarget],
              methods: { dailyLimits },
              behavior: { showOverlay: true },
              sharedPool: false,
            };
        await dbService.saveRule(nextRule);
        rulesPromise = null;
        return {
          ok: true,
          message: `Set daily limit of ${dailyLimitMinutes} minutes for ${normalizedTarget}.`,
        };
      }

      // remove_daily_limit
      let removed = false;
      for (const r of rules) {
        if (!r.methods?.dailyLimits) continue;
        const remaining = r.websites.filter(
          (w) => !isDomainMatch(w, normalizedTarget) && !isDomainMatch(normalizedTarget, w)
        );
        if (remaining.length !== r.websites.length) {
          removed = true;
          if (remaining.length === 0 && !r.isSystem) {
            await dbService.deleteRule(r.id);
          } else {
            await dbService.saveRule({ ...r, websites: remaining });
          }
        }
      }
      const limitSitePatches = sites
        .filter((s) => s.dailyLimit !== null && isDomainMatch(normalizedTarget, s.domain))
        .map((s) => ({ id: s.id, patches: { dailyLimit: null } }));
      if (limitSitePatches.length > 0) {
        removed = true;
        await dbService.patchSites(limitSitePatches);
      }
      rulesPromise = null;
      sitesPromise = null;
      return {
        ok: true,
        message: removed
          ? `Removed daily limit for ${normalizedTarget}.`
          : `${normalizedTarget} had no daily limit set.`,
      };
    },
    onResolveAppeal: async () => {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local
          .set({ [STORAGE_KEYS.GUARDIAN_PENDING_APPEAL]: null })
          .catch(() => {});
      }
      await updateStoredThread(threadId, preserveStreamingId, (t) => ({
        ...t,
        pendingAppeal: null,
      }));
    },
  };

  return { env, settings: mergedSettings };
}

export async function startGuardianChatTurnInBackground(
  payload: GuardianChatTurnPayload
): Promise<void> {
  const {
    threadsSnapshot,
    activeThreadId,
    threadId,
    assistantMessageId,
    messagesBeforeTurn,
    rollingSummary,
    rollingSummaryCursorId,
    pinnedGoal,
    userMessage,
    mode,
    pendingAppeal,
    attachment,
  } = payload;

  // Abort any stale turn for the same thread only if explicitly overlapping
  const prevController = activeControllers.get(threadId);
  if (prevController) {
    prevController.abort();
  }

  const controller = new AbortController();
  activeControllers.set(threadId, controller);

  await enqueueThreadWrite(async () => {
    await savePersistedThreads(threadsSnapshot, activeThreadId || threadId, assistantMessageId);
  });
  await setSessionGenerationState(
    { threadId, messageId: assistantMessageId, startedAt: Date.now() },
    true
  );

  let latestStreamedText = '';
  let lastEmitTs = 0;
  let lastPersistTs = 0;

  try {
    const { env, settings } = await buildBackgroundToolEnv(
      mode,
      pendingAppeal,
      threadId,
      assistantMessageId
    );

    const inferenceMode = normalizeInferencePreference(settings?.aiInferenceMode);
    if (auth && typeof auth.authStateReady === 'function') {
      await auth.authStateReady().catch(() => {});
    }
    const isSignedIn = Boolean(auth?.currentUser);

    // Fast preflight: if local AI isn't ready yet and signed-in cloud AI isn't available,
    // respond immediately with an actionable setup/sign-in state instead of hanging for 9-20s.
    if (
      (inferenceMode === 'prefer_on_device' || inferenceMode === 'only_on_device') &&
      env.onDeviceStatus &&
      env.onDeviceStatus !== 'available' &&
      (inferenceMode === 'only_on_device' || !isSignedIn)
    ) {
      const errorCode: AIServiceErrorCode =
        inferenceMode === 'prefer_on_device' ? 'AUTH_REQUIRED' : 'UNAVAILABLE';
      const content =
        env.onDeviceStatus === 'downloading'
          ? 'Local AI (Gemini Nano) is still finishing its one-time download in Chrome. Wait a moment and click Regenerate — or sign in with Google below for instant Cloud AI.'
          : env.onDeviceStatus === 'downloadable'
          ? 'Local AI (Gemini Nano) needs a quick one-time setup click before your first chat. Click Enable Local AI below — or sign in with Google for Cloud Gemini.'
          : inferenceMode === 'prefer_on_device'
          ? "On-device Gemini Nano isn't supported on this browser or device. Sign in with Google below to use Cloud Gemini AI."
          : 'On-device Gemini Nano is unavailable on this browser or device. Switch AI Mode in Settings and sign in with Google.';

      await updateStoredThread(threadId, null, (t) => ({
        ...t,
        updatedAt: Date.now(),
        messages: t.messages.map((m) =>
          m.id === assistantMessageId
            ? {
                ...m,
                content,
                status: 'complete',
                error: true,
                errorCode,
                onDeviceStatus: env.onDeviceStatus,
              }
            : m
        ),
      }));
      emitChatEventSafe({
        type: 'GUARDIAN_CHAT_TURN_FINISHED',
        threadId,
        messageId: assistantMessageId,
        status: 'complete',
        content,
        error: true,
        errorCode,
        onDeviceStatus: env.onDeviceStatus,
      });
      return;
    }

    if (
      (inferenceMode === 'prefer_on_device' || inferenceMode === 'only_on_device') &&
      env.onDeviceStatus === 'available' &&
      !isSignedIn
    ) {
      const chatCfg = getAIRoleConfig('guardian-chat');
      const isGeneralWarm = hasWarmBaseSession({
        outputLanguage: 'en',
        systemInstruction: CORE_GENERAL_PROMPT,
        temperature: chatCfg.onDeviceTemperature,
        topK: chatCfg.onDeviceTopK,
      });
      if (!isGeneralWarm) {
        emitChatEventSafe({
          type: 'GUARDIAN_CHAT_STREAM_UPDATE',
          threadId,
          messageId: assistantMessageId,
          content: '',
          toolStatus: 'Warming up local AI…',
        });
      }
    }

    const result = await guardianAIService.sendMessageStream({
      messagesBeforeTurn,
      rollingSummary,
      rollingSummaryCursorId,
      pinnedGoal,
      userMessage,
      mode,
      attachment,
      env,
      inferenceMode: normalizeInferencePreference(settings?.aiInferenceMode),
      cloudModel: settings?.aiCloudModel,
      signal: controller.signal,
      onToolStatus: (statusText) => {
        if (controller.signal.aborted) return;
        emitChatEventSafe({
          type: 'GUARDIAN_CHAT_STREAM_UPDATE',
          threadId,
          messageId: assistantMessageId,
          content: latestStreamedText,
          toolStatus: statusText,
        });
      },
      onTextUpdate: (visibleText) => {
        if (controller.signal.aborted) return;
        latestStreamedText = visibleText;
        const now = Date.now();
        if (now - lastEmitTs >= 75) {
          lastEmitTs = now;
          emitChatEventSafe({
            type: 'GUARDIAN_CHAT_STREAM_UPDATE',
            threadId,
            messageId: assistantMessageId,
            content: visibleText,
          });
        }
        if (now - lastPersistTs >= 450) {
          lastPersistTs = now;
          void updateStoredThread(threadId, assistantMessageId, (t) => ({
            ...t,
            updatedAt: Date.now(),
            messages: t.messages.map((m) =>
              m.id === assistantMessageId
                ? { ...m, content: visibleText, status: 'streaming' }
                : m
            ),
          }));
        }
      },
    });

    if (controller.signal.aborted || result.aborted) {
      const stoppedContent = result.text || latestStreamedText || 'Response stopped.';
      await updateStoredThread(threadId, null, (t) => ({
        ...t,
        updatedAt: Date.now(),
        messages: t.messages.map((m) =>
          m.id === assistantMessageId
            ? { ...m, status: 'stopped', content: stoppedContent }
            : m
        ),
      }));
      emitChatEventSafe({
        type: 'GUARDIAN_CHAT_TURN_FINISHED',
        threadId,
        messageId: assistantMessageId,
        status: 'stopped',
        content: stoppedContent,
      });
      return;
    }

    if (result.source === 'on_device') {
      void prewarmFocusDecisionModel(inferenceMode, {
        includeFullClassifier: false,
        includeGoalValidation: false,
      });
    }

    await updateStoredThread(threadId, null, (t) => ({
      ...t,
      updatedAt: Date.now(),
      rollingSummary: result.nextRollingSummary,
      rollingSummaryCursorId: result.nextRollingSummaryCursorId,
      pendingAppeal: result.appealResolved ? null : t.pendingAppeal,
      messages: t.messages.map((m) =>
        m.id === assistantMessageId
          ? {
              ...m,
              content: result.text,
              status: 'complete',
              source: result.source,
              fallbackUsed: result.fallbackUsed,
              fallbackReason: result.fallbackReason,
              actionCard: result.actionCard,
              settingWidgets: result.settingWidgets,
              toolActions: result.toolActions?.length ? result.toolActions : undefined,
            }
          : m
      ),
    }));

    emitChatEventSafe({
      type: 'GUARDIAN_CHAT_TURN_FINISHED',
      threadId,
      messageId: assistantMessageId,
      status: 'complete',
      content: result.text,
      source: result.source,
      fallbackUsed: result.fallbackUsed,
      fallbackReason: result.fallbackReason,
      actionCard: result.actionCard,
      settingWidgets: result.settingWidgets,
      toolActions: result.toolActions?.length ? result.toolActions : undefined,
      nextRollingSummary: result.nextRollingSummary,
      nextRollingSummaryCursorId: result.nextRollingSummaryCursorId,
      appealResolved: result.appealResolved,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      const stoppedContent = latestStreamedText.trim() ? latestStreamedText : 'Response stopped.';
      await updateStoredThread(threadId, null, (t) => ({
        ...t,
        updatedAt: Date.now(),
        messages: t.messages.map((m) =>
          m.id === assistantMessageId
            ? { ...m, status: 'stopped', content: stoppedContent }
            : m
        ),
      }));
      emitChatEventSafe({
        type: 'GUARDIAN_CHAT_TURN_FINISHED',
        threadId,
        messageId: assistantMessageId,
        status: 'stopped',
        content: stoppedContent,
      });
      return;
    }

    console.error('[GuardianChatRunner] AI turn failed:', err);
    const friendly = formatFriendlyAIError(err);
    const onDeviceStatus: OnDeviceStatus | undefined = friendly.onDeviceStatus;
    await updateStoredThread(threadId, null, (t) => ({
      ...t,
      updatedAt: Date.now(),
      messages: t.messages.map((m) =>
        m.id === assistantMessageId
          ? {
              ...m,
              content: friendly.content,
              status: 'complete',
              error: true,
              errorCode: friendly.errorCode,
              onDeviceStatus,
            }
          : m
      ),
    }));

    emitChatEventSafe({
      type: 'GUARDIAN_CHAT_TURN_FINISHED',
      threadId,
      messageId: assistantMessageId,
      status: 'complete',
      content: friendly.content,
      error: true,
      errorCode: friendly.errorCode,
      onDeviceStatus,
    });
  } finally {
    if (activeControllers.get(threadId) === controller) {
      activeControllers.delete(threadId);
    }
    if (activeControllers.size === 0) {
      await setSessionGenerationState(null, true);
    }
  }
}

export async function stopGuardianChatTurnInBackground(threadId?: string): Promise<void> {
  if (threadId) {
    const controller = activeControllers.get(threadId);
    if (controller) {
      controller.abort();
      activeControllers.delete(threadId);
    }
  } else {
    for (const [id, controller] of activeControllers.entries()) {
      controller.abort();
      activeControllers.delete(id);
    }
  }
  if (activeControllers.size === 0) {
    await setSessionGenerationState(null, false);
  }
}

export async function confirmGuardianActionInBackground(payload: {
  threadId: string;
  messageId: string;
  mode: GuardianMode;
  pendingAppeal?: GuardianAppealContext | null;
  pendingTool: { name: string; args: Record<string, any> };
}): Promise<{
  ok: boolean;
  summary: string;
  error?: string;
  followUpMessage: ChatMessage;
}> {
  const { env } = await buildBackgroundToolEnv(
    payload.mode,
    payload.pendingAppeal,
    payload.threadId,
    null
  );
  const execResult = await guardianAIService.confirmPendingAction(payload.pendingTool, env);

  const followUpMessage: ChatMessage = {
    id: createChatId(),
    role: 'assistant',
    content: execResult.ok
      ? `Confirmed — ${execResult.summary}.`
      : execResult.error || 'Could not apply that change.',
    timestamp: Date.now(),
    status: 'complete',
    ...(execResult.ok && execResult.summary ? { toolActions: [execResult.summary] } : {}),
    error: !execResult.ok,
  };

  await updateStoredThread(payload.threadId, null, (t) => ({
    ...t,
    updatedAt: Date.now(),
    messages: [
      ...t.messages.map((m) =>
        m.id === payload.messageId && m.actionCard
          ? {
              ...m,
              actionCard: {
                ...m.actionCard,
                status: execResult.ok ? ('applied' as const) : ('failed' as const),
                errorMessage: execResult.ok
                  ? undefined
                  : execResult.error || 'Could not apply that change.',
              },
            }
          : m
      ),
      followUpMessage,
    ],
  }));

  await setSessionGenerationState(null, true);
  emitChatEventSafe({
    type: 'GUARDIAN_CHAT_ACTION_CONFIRMED',
    threadId: payload.threadId,
    messageId: payload.messageId,
    ok: execResult.ok,
    error: execResult.error,
    followUpMessage,
  });

  return {
    ok: execResult.ok,
    summary: execResult.summary,
    error: execResult.error,
    followUpMessage,
  };
}
