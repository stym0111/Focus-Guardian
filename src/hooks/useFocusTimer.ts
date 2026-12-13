import { useState, useRef, useEffect, useCallback } from 'react';
import { FocusSession, FocusHistory, Settings, PomodoroTask } from '../types';
import { IS_EXTENSION, STORAGE_KEYS } from '../constants';
import { dbService } from '../services/db';
import { speak, speechMessages } from '../lib/speech';

function extractTagsAndName(input: string) {
  const tagRegex = /#([^\s#]+)/g;
  const tags: string[] = [];
  let match;
  while ((match = tagRegex.exec(input)) !== null) {
    const rawTag = match[1];
    if (rawTag && !tags.some(t => t.toLowerCase() === rawTag.toLowerCase())) {
      tags.push(rawTag);
    }
  }
  const name = input.replace(tagRegex, '').replace(/\s+/g, ' ').trim();
  return { name, tags };
}

interface UseFocusTimerProps {
  settings: Settings | null;
  isBlockAllExceptEnabled: boolean;
  selectedSound: string;
  isSoundEnabled: boolean;
  soundVolume: number;
  customSounds: { id: string; name: string; data: Blob; isBuiltIn?: boolean }[];
  setIsFocusSetupModalOpen: (open: boolean) => void;
  increaseUsageScore: () => void;
}

export function useFocusTimer({
  settings,
  isBlockAllExceptEnabled,
  selectedSound,
  isSoundEnabled,
  soundVolume,
  customSounds,
  setIsFocusSetupModalOpen,
  increaseUsageScore
}: UseFocusTimerProps) {
  const [focusSession, setFocusSession] = useState<FocusSession>({
    isActive: false,
    startTime: null,
    endTime: null,
    duration: 25 * 60,
    remainingTime: 25 * 60,
    mode: 'Focus'
  });
  
  const [countdownPhase, setCountdownPhase] = useState<'READY?' | 'SET' | 'GO!!' | 'ACTIVE' | 'PAUSED'>('READY?');
  const [breakDuration, setBreakDuration] = useState(settings?.shortBreakDuration ?? 5 * 60);
  const [isBreak, setIsBreak] = useState(false);

  useEffect(() => {
    if (typeof settings?.shortBreakDuration === 'number' && settings.shortBreakDuration >= 60) {
      setBreakDuration(settings.shortBreakDuration);
    }
  }, [settings?.shortBreakDuration]);
  
  const soundRef = useRef<HTMLAudioElement | null>(null);
  const isFocusSessionLoaded = useRef(false);

  // Load state from chrome storage
  useEffect(() => {
    const syncPhaseFromSession = (session: FocusSession | undefined | null) => {
      if (!session) return;
      setFocusSession(session);
      if (session.isActive) {
        setIsBreak(Boolean(session.isBreak));
        setCountdownPhase('ACTIVE');
      } else {
        setIsBreak(false);
        setCountdownPhase(
          session.remainingTime > 0 && session.remainingTime < session.duration ? 'PAUSED' : 'READY?'
        );
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.get([STORAGE_KEYS.FOCUS_SESSION], (result) => {
        if (result[STORAGE_KEYS.FOCUS_SESSION]) {
          syncPhaseFromSession(result[STORAGE_KEYS.FOCUS_SESSION] as FocusSession);
        }
        isFocusSessionLoaded.current = true;
      });

      const listener = (changes: any) => {
        if (changes[STORAGE_KEYS.FOCUS_SESSION]?.newValue) {
          syncPhaseFromSession(changes[STORAGE_KEYS.FOCUS_SESSION].newValue as FocusSession);
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    } else if (!IS_EXTENSION) {
      isFocusSessionLoaded.current = true;
    }
  }, []);

  const updateFocusSessionState = (newSession: FocusSession | ((prev: FocusSession) => FocusSession)) => {
    setFocusSession(prev => {
      const next = typeof newSession === 'function' ? newSession(prev) : newSession;
      if (typeof chrome !== 'undefined' && chrome.storage && isFocusSessionLoaded.current) {
         chrome.storage.local.set({ [STORAGE_KEYS.FOCUS_SESSION]: next });
      }
      return next;
    });
  };

  const startSession = async (skipSetup?: any) => {
    if (focusSession.isActive) {
      if (focusSession.startTime) {
        const elapsed = Math.round((Date.now() - focusSession.startTime) / 1000);
        const actualDuration = Math.min(elapsed, focusSession.duration);
        if (actualDuration > 5) {
          dbService.saveFocusHistory({
            id: focusSession.sessionId || Math.random().toString(36).substr(2, 9),
            startTime: focusSession.startTime,
            duration: actualDuration,
            targetDuration: focusSession.duration,
            mode: focusSession.mode,
            completed: false,
            task: focusSession.task,
            taskId: focusSession.taskId
          });
        }
      }
      updateFocusSessionState(prev => ({ ...prev, isActive: false, endTime: null }));
      setCountdownPhase('PAUSED');
      return;
    }

    const actuallySkip = skipSetup === true;

    if (!actuallySkip && isBlockAllExceptEnabled) {
      setIsFocusSetupModalOpen(true);
      return;
    }

    // Auto link or register task in pomodoroTasks if task text is present
    let currentTaskId = focusSession.taskId;
    let currentTaskName = focusSession.task;
    const rawTask = (focusSession.task || '').trim();

    if (rawTask) {
      const { name, tags } = extractTagsAndName(rawTask);
      const cleanName = name || rawTask;
      try {
        const existingTasks = await dbService.getPomodoroTasks();
        let matched = currentTaskId ? existingTasks.find(t => t.id === currentTaskId) : undefined;
        if (!matched && cleanName) {
          matched = existingTasks.find(t => t.name.toLowerCase() === cleanName.toLowerCase());
        }

        if (matched) {
          currentTaskId = matched.id;
          currentTaskName = matched.name;
        } else {
          const newTask: PomodoroTask = {
            id: Math.random().toString(36).substr(2, 9),
            name: cleanName,
            tags,
            createdAt: Date.now(),
            targetSessions: 1,
            isCompleted: false
          };
          await dbService.savePomodoroTask(newTask);
          currentTaskId = newTask.id;
          currentTaskName = newTask.name;
        }
      } catch (err) {
        console.error('Failed linking pomodoro task:', err);
      }
    }

    setCountdownPhase('READY?');
    setTimeout(() => {
      setCountdownPhase('SET');
      setTimeout(() => {
        setCountdownPhase('GO!!');
        const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2568/2568-preview.mp3');
        audio.volume = Math.min(soundVolume, 0.4);
        audio.play().catch(() => {});
        
        setTimeout(() => {
          setCountdownPhase('ACTIVE');
          increaseUsageScore();
          const now = Date.now();
          const remaining = (focusSession.remainingTime > 0 && focusSession.remainingTime < focusSession.duration)
            ? focusSession.remainingTime
            : focusSession.duration;
          const endTime = now + (remaining * 1000);
          const sessionId = focusSession.sessionId || Math.random().toString(36).substr(2, 9);
          
          const initialSession = { 
            ...focusSession, 
            isActive: true, 
            startTime: focusSession.startTime || now, 
            endTime,
            remainingTime: remaining,
            sessionId,
            task: currentTaskName || focusSession.task,
            taskId: currentTaskId || focusSession.taskId
          };
          
          updateFocusSessionState(initialSession);

          const historyEntry: FocusHistory = {
            id: sessionId,
            startTime: now,
            duration: 0,
            targetDuration: focusSession.duration,
            mode: focusSession.mode,
            completed: false,
            task: initialSession.task,
            taskId: initialSession.taskId
          };
          dbService.saveFocusHistory(historyEntry);
        }, 800);
      }, 800);
    }, 400);
  };

  // Adaptive Focus Soundscapes
  useEffect(() => {
    if (IS_EXTENSION) return;

    const isFocus = focusSession.isActive && !isBreak;
    
    if (isFocus && isSoundEnabled) {
      const customSound = customSounds.find(s => s.id === selectedSound);
      const audioUrl = customSound 
        ? URL.createObjectURL(customSound.data) 
        : `/${selectedSound}.mp4`;
      
      const FADE_DUR = 2; // seconds of crossfade
      
      let audio1 = new Audio(audioUrl);
      let audio2 = new Audio(audioUrl);
      let currentAudio = audio1;
      let nextAudio = audio2;
      let checkInterval: any;
      let isFading = false;
      let isUnmounted = false;
      
      const setupAudio = () => {
        if (soundRef.current && (soundRef.current as any).rawUrl === audioUrl) {
           audio1 = (soundRef.current as any).audio1;
           audio2 = (soundRef.current as any).audio2;
           currentAudio = (soundRef.current as any).currentAudio;
           nextAudio = (soundRef.current as any).nextAudio;
        } else {
           audio1.volume = soundVolume;
           audio2.volume = 0;
           audio2.pause();
        }

        const handleError = () => {
          if (customSound) {
            console.warn(`Custom sound "${customSound.name}" failed to load or play.`);
          } else {
            console.warn(`Soundscape file "${selectedSound}.mp4" not found in root directory.`);
          }
        };

        audio1.addEventListener('error', handleError);

        const tryPlay = async () => {
          try {
            await currentAudio.play();
            checkInterval = setInterval(() => {
               if (isUnmounted || !currentAudio.duration) return;
               const remaining = currentAudio.duration - currentAudio.currentTime;
               if (remaining <= FADE_DUR && remaining > 0 && !isFading) {
                   isFading = true;
                   
                   nextAudio.currentTime = 0;
                   nextAudio.volume = 0;
                   nextAudio.play().catch(e => console.log('Crossfade play err:', e));
                   
                   const fadeStep = 50;
                   const totalSteps = (FADE_DUR * 1000) / fadeStep;
                   let currentStep = 0;
                   const fadeInterval = setInterval(() => {
                       currentStep++;
                       if (currentStep >= totalSteps) {
                           clearInterval(fadeInterval);
                           currentAudio.pause();
                           currentAudio.volume = 0;
                           let temp = currentAudio;
                           currentAudio = nextAudio;
                           nextAudio = temp;
                           isFading = false;
                           if (soundRef.current) {
                             (soundRef.current as any).currentAudio = currentAudio;
                             (soundRef.current as any).nextAudio = nextAudio;
                           }
                           return;
                       }
                       const ratio = currentStep / totalSteps;
                       nextAudio.volume = Math.min(soundVolume, soundVolume * ratio);
                       currentAudio.volume = Math.max(0, soundVolume * (1 - ratio));
                   }, fadeStep);
               }
            }, 200);

            (soundRef.current as any) = { 
              audio1, audio2, currentAudio, nextAudio, checkInterval, rawUrl: audioUrl, setVolume: (v: number) => {
                 currentAudio.volume = v;
              }
            };

          } catch (err) {
            console.warn(`Playback failed:`, err);
          }
        };
        
        tryPlay();

        return () => {
          isUnmounted = true;
          clearInterval(checkInterval);
          audio1.removeEventListener('error', handleError);
          try {
            audio1.pause();
            audio2.pause();
            currentAudio.pause();
            nextAudio.pause();
          } catch (e) {}
          soundRef.current = null;
          if (customSound) URL.revokeObjectURL(audioUrl);
        };
      };

      return setupAudio();
    } else {
      if (soundRef.current) {
        try {
          if ((soundRef.current as any).checkInterval) {
            clearInterval((soundRef.current as any).checkInterval);
          }
          (soundRef.current as any).currentAudio?.pause();
          (soundRef.current as any).audio1?.pause();
          (soundRef.current as any).audio2?.pause();
          if ((soundRef.current as any).currentAudio) (soundRef.current as any).currentAudio.currentTime = 0;
          if ((soundRef.current as any).audio1) (soundRef.current as any).audio1.currentTime = 0;
          if ((soundRef.current as any).audio2) (soundRef.current as any).audio2.currentTime = 0;
        } catch (e) {}
        soundRef.current = null;
      }
    }
  }, [focusSession.isActive, isSoundEnabled, selectedSound, isBreak, customSounds?.length, soundVolume]);

  const resetSession = useCallback(async () => {
    if (focusSession.isActive && focusSession.startTime) {
      const elapsed = Math.round((Date.now() - focusSession.startTime) / 1000);
      const actualDuration = Math.min(elapsed, focusSession.duration);
      if (actualDuration > 5) {
        await dbService.saveFocusHistory({
          id: focusSession.sessionId || Math.random().toString(36).substr(2, 9),
          startTime: focusSession.startTime,
          duration: actualDuration,
          targetDuration: focusSession.duration,
          mode: focusSession.mode,
          completed: false,
          task: focusSession.task,
          taskId: focusSession.taskId
        });
      }
    }

    if (soundRef.current) {
      try {
        if ((soundRef.current as any).checkInterval) {
          clearInterval((soundRef.current as any).checkInterval);
        }
        (soundRef.current as any).currentAudio?.pause();
        (soundRef.current as any).audio1?.pause();
        (soundRef.current as any).audio2?.pause();
        if ((soundRef.current as any).currentAudio) (soundRef.current as any).currentAudio.currentTime = 0;
        if ((soundRef.current as any).audio1) (soundRef.current as any).audio1.currentTime = 0;
        if ((soundRef.current as any).audio2) (soundRef.current as any).audio2.currentTime = 0;
      } catch (e) {}
      soundRef.current = null;
    }

    if (typeof chrome !== 'undefined' && chrome.offscreen) {
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'STOP_AUDIO' }).catch(() => {});
    }

    updateFocusSessionState(prev => ({
      ...prev,
      isActive: false,
      remainingTime: prev.duration,
      startTime: null,
      endTime: null,
      sessionId: undefined,
      isBreak: false
    }));
    setIsBreak(false);
    setCountdownPhase('READY?');

    if (settings?.isVoiceEnabled ?? true) {
      speak(speechMessages.timerReset());
    }
  }, [focusSession, settings?.isVoiceEnabled]);

  useEffect(() => {
    if (soundRef.current && (soundRef.current as any).setVolume) {
      (soundRef.current as any).setVolume(soundVolume);
    } else if (soundRef.current && soundRef.current instanceof HTMLAudioElement) {
       soundRef.current.volume = soundVolume;
    }
  }, [soundVolume]);

  // Local display timer for smooth UI
  useEffect(() => {
    if (!focusSession.isActive || !focusSession.endTime) return;

    const interval = setInterval(() => {
      const now = Date.now();
      const remaining = Math.max(0, Math.round((focusSession.endTime! - now) / 1000));
      setFocusSession(prev => prev.remainingTime === remaining ? prev : { ...prev, remainingTime: remaining });
    }, 1000);

    return () => clearInterval(interval);
  }, [focusSession.isActive, focusSession.endTime]);

  // Local fallback timer for preview
  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
      return; 
    }

    if (!focusSession.isActive) return;

    const interval = setInterval(async () => {
      setFocusSession(prev => {
        if (prev.remainingTime <= 0) {
          const isBreakSession = (prev as any).isBreak || false;
          
          if (!isBreakSession) {
            const historyEntry: FocusHistory = {
              id: prev.sessionId || Math.random().toString(36).substr(2, 9),
              startTime: prev.startTime || Date.now(),
              duration: prev.duration,
              targetDuration: prev.duration,
              mode: prev.mode,
              completed: true,
              task: prev.task,
              taskId: prev.taskId
            };
            dbService.saveFocusHistory(historyEntry);
            
            return {
              ...prev,
              isBreak: true,
              remainingTime: breakDuration,
              startTime: Date.now()
            } as any;
          } else {
            return {
              ...prev,
              isBreak: false,
              isActive: false,
              remainingTime: prev.duration
            } as any;
          }
        }
        return { ...prev, remainingTime: prev.remainingTime - 1 };
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [focusSession.isActive, breakDuration]);

  return {
    focusSession,
    setFocusSession: updateFocusSessionState,
    countdownPhase,
    setCountdownPhase,
    breakDuration,
    setBreakDuration,
    isBreak,
    setIsBreak,
    startSession,
    resetSession
  };
}
