import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAppContext } from '../../contexts/AppContext';
import { useTranslation } from '../../contexts/I18nContext';
import { dbService } from '../../services/db';
import { getAvailableVoices } from '../../lib/speech';
import { signIn, signOut, updateSharingPreferences, FIREBASE_ENABLED } from '../../firebase';
import { IS_EXTENSION, SESSION_STORAGE_KEYS, STORAGE_KEYS } from '../../constants';
import {
  aiService,
  checkOnDeviceAvailability,
  getSupportedCloudModels,
  normalizeInferencePreference,
  subscribeRemoteModelConfig,
  type CloudModelMetadata,
  type OnDeviceStatus,
} from '../../ai';
import { prewarmFocusDecisionModel } from '../../ai/focusDecision';
import { guardianAIService } from '../../ai/guardian';
import type { SettingsRuntimeSnapshot } from '../../settings/catalog';

export interface UseSettingsControllersOptions {
  onSaved?: (settingId?: string) => void;
  onError?: (error: string | null) => void;
}

export function useSettingsControllers(options?: UseSettingsControllersOptions) {
  const { t, language, setLanguage, availableLanguages } = useTranslation();
  const {
    settings,
    updateSettings,
    strictModeCountdown,
    toggleStrictMode,
    exportData,
    resetData,
    focusSession,
    setFocusSession,
    countdownPhase,
    breakDuration,
    setBreakDuration,
    isSoundEnabled,
    selectedSound,
    soundVolume,
    customSounds = [],
    setCustomSounds,
    isVoiceEnabled,
    voiceURI,
    isBlockAllExceptEnabled,
    focusAllowedSites = [],
    user,
    isAuthReady,
    userProfile,
    setUserProfile,
    isAuthLoading,
    setIsAuthLoading,
    isSharingLoading,
    setIsSharingLoading,
    confirmModal,
    setConfirmModal,
    increaseUsageScore,
  } = useAppContext() as any;

  const [savedSettingId, setSavedSettingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [isAdminInstalled, setIsAdminInstalled] = useState(false);
  const [isIncognitoAllowed, setIsIncognitoAllowed] = useState(false);
  const [allowedSitesDraft, setAllowedSitesDraft] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [onDeviceStatus, setOnDeviceStatus] = useState<OnDeviceStatus>('unavailable');
  const [nanoDownloadProgress, setNanoDownloadProgress] = useState<number | null>(null);
  const [isDownloadingNano, setIsDownloadingNano] = useState(false);
  const [supportedCloudModels, setSupportedCloudModels] = useState<CloudModelMetadata[]>(() =>
    getSupportedCloudModels()
  );
  const [aiHealth, setAiHealth] = useState<{
    status: 'ok' | 'fail_open' | 'fallback';
    source?: 'on_device' | 'in_cloud';
    reason?: string;
    errorCode?: string;
    updatedAt: number;
  } | null>(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSavedRef = useRef(options?.onSaved);
  const onErrorRef = useRef(options?.onError);
  onSavedRef.current = options?.onSaved;
  onErrorRef.current = options?.onError;

  const reportError = useCallback((msg: string | null) => {
    setStatusError(msg);
    onErrorRef.current?.(msg);
  }, []);

  const flashSaved = useCallback((settingId?: string) => {
    setStatusError(null);
    onErrorRef.current?.(null);
    setSavedNotice(true);
    if (settingId) setSavedSettingId(settingId);
    onSavedRef.current?.(settingId);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      setSavedNotice(false);
      setSavedSettingId(null);
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Load voices for TTS dropdown
  useEffect(() => {
    const loadVoices = () => setVoices(getAvailableVoices());
    loadVoices();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      return () => {
        window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      };
    }
  }, []);

  // Detect uninstall protection (admin/force-installed)
  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.management?.getSelf) {
      chrome.management.getSelf((info) => {
        if (info && info.installType === 'admin') {
          setIsAdminInstalled(true);
        }
      });
    }
  }, []);

  // Detect on-device Gemini Nano status, cloud model config, and AI runtime health
  useEffect(() => {
    let mounted = true;
    checkOnDeviceAvailability().then((status) => {
      if (mounted) setOnDeviceStatus(status);
    });
    const unsubscribe = subscribeRemoteModelConfig((cfg) => {
      if (mounted) setSupportedCloudModels(cfg.supportedCloudModels);
    });
    if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.storage?.session) {
      chrome.storage.session
        .get([SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH])
        .then((res) => {
          if (!mounted) return;
          const val = res?.[SESSION_STORAGE_KEYS.AI_RUNTIME_HEALTH];
          if (val && typeof val === 'object') setAiHealth(val as any);
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const refreshIncognitoAccess = useCallback(() => {
    if (typeof chrome !== 'undefined' && chrome.extension?.isAllowedIncognitoAccess) {
      chrome.extension.isAllowedIncognitoAccess((allowed) => {
        setIsIncognitoAllowed(Boolean(allowed));
      });
    }
  }, []);

  useEffect(() => {
    refreshIncognitoAccess();
    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshIncognitoAccess();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [refreshIncognitoAccess]);

  useEffect(() => {
    setAllowedSitesDraft(null);
  }, [focusAllowedSites?.join(',')]);

  const handleDownloadGeminiNano = useCallback(() => {
    if (isDownloadingNano) return;
    reportError(null);
    setIsDownloadingNano(true);
    setOnDeviceStatus('downloading');
    setNanoDownloadProgress(0);

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local
        .set({ [STORAGE_KEYS.LOCAL_AI_DOWNLOAD_STATE]: { startedAt: Date.now() } })
        .catch(() => {});
    }

    // Call synchronously in the click handler so Chrome's transient user activation stays valid.
    void aiService
      .warmUpLocalModel({
        skipAvailabilityCheck: true,
        onProgress: (p) => {
          setNanoDownloadProgress(Math.max(0, Math.min(100, Math.round(p * 100))));
        },
      })
      .then((nextStatus) => {
        setOnDeviceStatus(nextStatus);
        if (nextStatus === 'available') {
          setNanoDownloadProgress(100);
          flashSaved('ai-inference-mode');
          const mode = normalizeInferencePreference(settings?.aiInferenceMode);
          if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({ type: 'PREWARM_GUARDIAN_AI' }, () => {
              void chrome.runtime?.lastError;
            });
          } else {
            void guardianAIService
              .prewarmGeneralSession(mode)
              .then(() => prewarmFocusDecisionModel(mode, { includeGoalValidation: false }));
          }
        } else if (nextStatus === 'unavailable') {
          reportError('On-device Gemini Nano is not supported on this device or Chrome build.');
        }
      })
      .catch((err) => {
        console.error('Failed to download Gemini Nano:', err);
        reportError('Could not complete Gemini Nano download. Please try again.');
        void checkOnDeviceAvailability().then(setOnDeviceStatus);
      })
      .finally(() => {
        setIsDownloadingNano(false);
      });
  }, [flashSaved, isDownloadingNano, reportError]);

  const handleIncognitoToggle = useCallback(
    (next: boolean) => {
      const extensionId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
      if (!extensionId || typeof chrome === 'undefined' || !chrome.tabs?.create) {
        reportError('Incognito permissions can only be configured inside the Chrome extension.');
        return;
      }

      const url = `chrome://extensions/?id=${extensionId}`;
      const guidance = next
        ? 'On the next page, find "Allow in Incognito" option and enable it.'
        : 'On the next page, find "Allow in Incognito" option and disable it.';

      if (typeof window !== 'undefined' && typeof window.alert === 'function') {
        window.alert(guidance);
      }
      chrome.tabs.create({ url });
    },
    [reportError]
  );

  const openUninstallProtection = useCallback(() => {
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('uninstall-protection.html')
        : '/uninstall-protection.html';

    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  const handleUploadSound = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      e.target.value = '';

      const isAudio =
        file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|opus)$/i.test(file.name);

      if (!isAudio) {
        reportError('Please select a valid audio file (MP3, WAV, OGG, or M4A).');
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        reportError('Audio file is too large. Please upload a file under 15 MB.');
        return;
      }

      try {
        const arrayBuffer = await file.arrayBuffer();
        const audioBlob = new Blob([arrayBuffer], { type: file.type || 'audio/mpeg' });
        const newSound = {
          id: `custom-${Date.now()}`,
          name: file.name,
          data: audioBlob as any,
        };
        await dbService.saveSound(newSound);
        setCustomSounds((prev: any[]) => [...prev, newSound]);
        updateSettings({ selectedSound: newSound.id });
        flashSaved('focus-soundscape');
      } catch (err) {
        console.error('Failed to save custom sound:', err);
        reportError('Could not save custom sound. Browser storage quota may be full.');
      }
    },
    [flashSaved, reportError, setCustomSounds, updateSettings]
  );

  const handleDeleteCustomSound = useCallback(async () => {
    if (!selectedSound?.startsWith('custom-')) return;
    await dbService.deleteSound(selectedSound);
    setCustomSounds((prev: any[]) => prev.filter((s: any) => s.id !== selectedSound));
    updateSettings({ selectedSound: 'rain' });
    flashSaved('focus-soundscape');
  }, [flashSaved, selectedSound, setCustomSounds, updateSettings]);

  const handleSignIn = useCallback(
    async (settingId?: string) => {
      if (!FIREBASE_ENABLED || isAuthLoading) return;
      setIsAuthLoading(true);
      try {
        await signIn();
        flashSaved(settingId);
      } catch (err) {
        console.error('Sign in failed:', err);
        reportError('Sign-in was cancelled or could not complete.');
      } finally {
        setIsAuthLoading(false);
      }
    },
    [flashSaved, isAuthLoading, reportError, setIsAuthLoading]
  );

  const handleSignOut = useCallback(async () => {
    setIsAuthLoading(true);
    try {
      await signOut();
      flashSaved('google-account');
    } catch (err) {
      console.error('Sign out failed:', err);
      reportError('Failed to sign out. Please try again.');
    } finally {
      setIsAuthLoading(false);
    }
  }, [flashSaved, reportError, setIsAuthLoading]);

  const handleUpdateSharing = useCallback(
    async (patch: { isPublic?: boolean; shareTopSite?: boolean }, settingId: string) => {
      if (!user) return;
      setIsSharingLoading(true);
      try {
        const nextPublic = patch.isPublic ?? userProfile?.sharingPreferences?.isPublic ?? true;
        const nextTopSite =
          patch.shareTopSite ?? userProfile?.sharingPreferences?.shareTopSite ?? true;
        await updateSharingPreferences(nextTopSite, nextPublic);
        if (userProfile) {
          setUserProfile({
            ...userProfile,
            sharingPreferences: {
              ...userProfile.sharingPreferences,
              isPublic: nextPublic,
              shareTopSite: nextTopSite,
            },
          });
        }
        flashSaved(settingId);
      } catch (err) {
        console.error('Failed to update sharing preference:', err);
        reportError('Could not update sharing preference.');
      } finally {
        setIsSharingLoading(false);
      }
    },
    [flashSaved, reportError, setIsSharingLoading, setUserProfile, user, userProfile]
  );

  const runtimeSnapshot: SettingsRuntimeSnapshot = {
    settings,
    focusSession,
    breakDuration,
    language,
    supportedCloudModels,
    customSounds,
    user,
    userProfile,
    isIncognitoAllowed,
    isAdminInstalled,
    onDeviceStatus,
  };

  return {
    t,
    language,
    setLanguage,
    availableLanguages,
    settings,
    updateSettings,
    strictModeCountdown,
    toggleStrictMode,
    exportData,
    resetData,
    focusSession,
    setFocusSession,
    countdownPhase,
    breakDuration: settings?.shortBreakDuration ?? breakDuration ?? 5 * 60,
    setBreakDuration,
    longBreakDuration: settings?.longBreakDuration ?? 15 * 60,
    longBreakInterval: settings?.longBreakInterval ?? 4,
    autoStartBreaks: settings?.autoStartBreaks ?? false,
    autoStartFocus: settings?.autoStartFocus ?? false,
    voiceVolume: settings?.voiceVolume ?? 0.8,
    wakeHour: settings?.wakeHour ?? 8,
    sleepHour: settings?.sleepHour ?? 22,
    isSoundEnabled,
    selectedSound,
    soundVolume,
    customSounds,
    isVoiceEnabled,
    voiceURI,
    voices,
    isBlockAllExceptEnabled,
    focusAllowedSites,
    allowedSitesDraft,
    setAllowedSitesDraft,
    user,
    isAuthReady,
    userProfile,
    isAuthLoading,
    isSharingLoading,
    confirmModal,
    setConfirmModal,
    increaseUsageScore,
    isAdminInstalled,
    isIncognitoAllowed,
    onDeviceStatus,
    nanoDownloadProgress,
    isDownloadingNano,
    supportedCloudModels,
    aiHealth,
    savedSettingId,
    savedNotice,
    statusError,
    setStatusError: reportError,
    flashSaved,
    handleDownloadGeminiNano,
    handleIncognitoToggle,
    openUninstallProtection,
    handleUploadSound,
    handleDeleteCustomSound,
    handleSignIn,
    handleSignOut,
    handleUpdateSharing,
    runtimeSnapshot,
  };
}

export type SettingsControllers = ReturnType<typeof useSettingsControllers>;
