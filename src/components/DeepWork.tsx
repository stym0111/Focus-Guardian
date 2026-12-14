import { useAppContext } from '../contexts/AppContext';
import { useTranslation } from '../contexts/I18nContext';
import { useNavigate } from 'react-router-dom';
import React from 'react';
import { Settings as SettingsIcon, Play, Pause, RotateCcw, Plus, Trash2, Shield, ShieldOff, ChevronDown, History, Music, Volume1, Volume2, Star, Check } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../lib/utils';
import { IS_EXTENSION } from '../constants';
import { Button } from './ui';
import { dbService } from '../services/db';
import { FocusHistory, FocusSession, CustomSound, Settings } from '../types';
import { HistorySubtab } from './HistorySubtab';
import { getAvailableVoices } from '../lib/speech';

export interface DeepWorkProps {
  focusSession: FocusSession;
  breakDuration: number;
  setFocusSession: React.Dispatch<React.SetStateAction<FocusSession>>;
  countdownPhase: string | null;
  startSession: (skipSetup?: any) => void;
  setIsBreak: React.Dispatch<React.SetStateAction<boolean>>;
  setCountdownPhase: React.Dispatch<React.SetStateAction<string | null>>;
  focusHistory: FocusHistory[];
  setBreakDuration: React.Dispatch<React.SetStateAction<number>>;
  updateSettings: (patches: Partial<Settings>) => void;
  isSoundEnabled: boolean;
  isVoiceEnabled: boolean;
  voiceURI: string;
  increaseUsageScore: () => void;
  soundVolume: number;
  setCustomSounds: React.Dispatch<React.SetStateAction<CustomSound[]>>;
  selectedSound: string;
  customSounds: CustomSound[];
  isBlockAllExceptEnabled: boolean;
  focusAllowedSites: string[];
}

export const DeepWork = () => {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const {
    focusSession,
  breakDuration,
  setFocusSession,
  countdownPhase,
  startSession,
  resetSession,
  setIsBreak,
  setCountdownPhase,
  focusHistory = [],
  setBreakDuration,
  updateSettings,
  isSoundEnabled,
  isVoiceEnabled,
  voiceURI,
  increaseUsageScore,
  soundVolume,
  setCustomSounds,
  selectedSound,
  customSounds = [],
  isBlockAllExceptEnabled,
  focusAllowedSites = [],
  isPremium,
  setShowPremiumModal,
  settings
  } = useAppContext() as any;

  const [deepWorkTab, setDeepWorkTab] = React.useState<'Pomodoro' | 'History' | 'Settings'>('Pomodoro');
  const [expandedHistoryGroups, setExpandedHistoryGroups] = React.useState<Record<string, boolean>>({});

  const [editingField, setEditingField] = React.useState<'minutes' | 'seconds' | null>(null);
  const [tempValue, setTempValue] = React.useState('');

  const [showSavedBadge, setShowSavedBadge] = React.useState(false);
  const saveTimerRef = React.useRef<any>(null);

  const triggerSavedBadge = React.useCallback(() => {
    setShowSavedBadge(true);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      setShowSavedBadge(false);
    }, 2000);
  }, []);

  const [allowedSitesText, setAllowedSitesText] = React.useState<string | null>(null);
  const [voices, setVoices] = React.useState<SpeechSynthesisVoice[]>([]);

  React.useEffect(() => {
    const loadVoices = () => {
      setVoices(getAvailableVoices());
    };
    loadVoices();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      return () => {
        window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      };
    }
  }, []);

  React.useEffect(() => {
    setAllowedSitesText(null);
  }, [focusAllowedSites?.join(',')]);

  const isBreakSession = (focusSession as any).isBreak;

const renderPomodoro = () => {
  const minutes = Math.floor(focusSession.remainingTime / 60);
  const seconds = Math.floor(focusSession.remainingTime % 60);
  const radius = 110;
  const circumference = 2 * Math.PI * radius;
  const progress = focusSession.remainingTime / (isBreakSession ? breakDuration : focusSession.duration);
  const offset = circumference * (1 - progress);

  return (
    <div className="space-y-6 flex flex-col items-center w-full">
      <div className="relative flex items-center justify-center">
        <svg className="w-64 h-64 -rotate-90">
          <circle
            cx="128"
            cy="128"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="8"
            className="text-zinc-100 dark:text-slate-700"
          />
          <circle
            cx="128"
            cy="128"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="8"
            strokeLinecap="round"
            className={cn("transition-all duration-300", isBreakSession ? "text-amber-500" : "text-emerald-500")}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={editingField === 'minutes' ? tempValue : minutes.toString().padStart(2, '0')}
              readOnly={focusSession.isActive}
              onFocus={() => {
                if (!focusSession.isActive) {
                  setEditingField('minutes');
                  setTempValue(minutes.toString().padStart(2, '0'));
                }
              }}
              onChange={(e) => {
                if (e.target.value.length <= 3) {
                  setTempValue(e.target.value.replace(/\D/g, ''));
                }
              }}
              onBlur={() => {
                if (editingField === 'minutes') {
                  const rawVal = parseInt(tempValue || '0', 10);
                  const val = Math.min(Math.max(isNaN(rawVal) ? 1 : rawVal, 1), 720);
                  setFocusSession(prev => {
                    const s = Math.floor(prev.remainingTime % 60);
                    const newTotal = (val * 60) + s;
                    return { ...prev, duration: newTotal, remainingTime: newTotal };
                  });
                  setEditingField(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              className={cn(
                "w-20 text-center bg-transparent text-6xl font-black tracking-tighter text-slate-800 dark:text-white px-0 rounded-lg outline-none focus:bg-slate-200 dark:focus:bg-zinc-800",
                !focusSession.isActive ? "cursor-text" : "cursor-default"
              )}
            />
            <span className="text-5xl font-black text-zinc-300 dark:text-slate-600 mb-2">:</span>
            <input
              type="text"
              value={editingField === 'seconds' ? tempValue : seconds.toString().padStart(2, '0')}
              readOnly={focusSession.isActive}
              onFocus={() => {
                if (!focusSession.isActive) {
                  setEditingField('seconds');
                  setTempValue(seconds.toString().padStart(2, '0'));
                }
              }}
              onChange={(e) => {
                if (e.target.value.length <= 2) {
                  setTempValue(e.target.value.replace(/\D/g, ''));
                }
              }}
              onBlur={() => {
                if (editingField === 'seconds') {
                  const rawVal = parseInt(tempValue || '0', 10);
                  const val = Math.min(Math.max(isNaN(rawVal) ? 0 : rawVal, 0), 59);
                  setFocusSession(prev => {
                    const m = Math.floor(prev.remainingTime / 60);
                    const newTotal = (m * 60) + val;
                    return { ...prev, duration: newTotal, remainingTime: newTotal };
                  });
                  setEditingField(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              className={cn(
                "w-20 text-center bg-transparent text-6xl font-black tracking-tighter text-slate-800 dark:text-white px-0 rounded-lg outline-none focus:bg-slate-200 dark:focus:bg-zinc-800",
                !focusSession.isActive ? "cursor-text" : "cursor-default"
              )}
            />
          </div>
          <span className={cn("text-sm font-bold uppercase tracking-widest mt-2", isBreakSession ? "text-amber-500" : "text-zinc-400")}>
            {focusSession.isActive ? (isBreakSession ? t('breakTime') : (t(countdownPhase.toLowerCase().replace(/[^a-z]/g, '')) || countdownPhase)) : (t(countdownPhase.toLowerCase().replace(/[^a-z]/g, '')) || countdownPhase)}
          </span>
        </div>
      </div>

      <div className="w-full">
        {isBreakSession ? (
          <div className="w-full px-4 py-2 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300 rounded-xl text-center text-sm font-semibold">
            {Math.max(1, Math.round((breakDuration || 5 * 60) / 60))}m Break &bull; {t('breakTime') || 'Break Time'}
          </div>
        ) : (
          <input
            type="text"
            placeholder={t('taskPlaceholder') || "What are you working on? (Optional)"}
            value={focusSession.task || ''}
            onFocus={() => {
              if (!focusSession.isActive && IS_EXTENSION && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage({ type: 'PREWARM_AI1_STAGE1' }, () => {
                  void chrome.runtime?.lastError;
                });
              }
            }}
            onChange={(e) => {
              setFocusSession(prev => ({ ...prev, task: e.target.value }));
            }}
            disabled={focusSession.isActive}
            className={cn(
              "w-full px-4 opacity-50 py-2 bg-white shadow-sm dark:shadow-none dark:bg-zinc-800/50 border border-slate-300 dark:border-zinc-700/50 text-slate-800 dark:text-zinc-100 rounded-xl text-center text-sm font-semibold placeholder:text-zinc-400 dark:placeholder:text-slate-500 outline-none transition-all",
              !focusSession.isActive && "focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500/50",
              focusSession.isActive && "opacity-75"
            )}
          />
        )}
      </div>

      <div className="flex items-center gap-4 w-full">
        <Button 
          variant={focusSession.isActive ? 'secondary' : 'primary'}
          className={`flex-1 py-4 text-lg relative ${
            (!isPremium && !focusSession.isActive)
              ? 'border border-amber-400 dark:border-amber-500 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-amber-950 dark:text-amber-200'
              : ''
          }`}
          onClick={() => {
            if (!isPremium && !focusSession.isActive) {
              navigate('/premium');
              return;
            }
            startSession();
          }}
        >
          {focusSession.isActive ? <Pause size={24} /> : <Play size={24} />}
          {focusSession.isActive ? t('pause') : t('startSession')}
          {!isPremium && !focusSession.isActive && (
            <span className="absolute -top-2 -right-2 text-[16px] leading-none select-none">✨</span>
          )}
        </Button>
        <Button 
          variant="outline" 
          className="p-4"
          onClick={() => {
            if (resetSession) {
              resetSession();
            } else {
              if (focusSession.isActive && focusSession.startTime) {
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
              setFocusSession(prev => ({ 
                ...prev, 
                isActive: false, 
                remainingTime: prev.duration,
                endTime: null,
                isBreak: false 
              } as any));
              setIsBreak(false);
              setCountdownPhase(t('ready'));
            }
          }}
          title={t('resetTimer') || "Reset Timer"}
        >
          <RotateCcw size={24} />
        </Button>
      </div>
    </div>
  );
};

const renderSettings = () => {
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const trackBg = isDark ? '#3f3f46' : '#e4e4e7';

  const longBreakDuration = settings?.longBreakDuration ?? 15 * 60;
  const longBreakInterval = settings?.longBreakInterval ?? 4;
  const autoStartBreaks = settings?.autoStartBreaks ?? false;
  const autoStartFocus = settings?.autoStartFocus ?? false;
  const voiceVolume = settings?.voiceVolume ?? 0.8;

  return (
    <div className="w-full space-y-4 relative">
      {/* Top Auto-saved Badge (Non-blocking, no extra blank space) */}
      <AnimatePresence>
        {showSavedBadge && (
          <motion.div 
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="flex justify-end pb-1"
          >
            <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 px-2.5 py-0.5 rounded-full flex items-center gap-1.5 shadow-xs">
              <Check size={12} className="text-emerald-500" /> Auto-saved
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 1. Timer Durations Card */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="grid grid-cols-2 gap-3">
          {/* Work */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block">
              Work (min)
            </label>
            <input 
              type="number" 
              min={1}
              max={720}
              step={1}
              value={Math.floor(focusSession.duration / 60)}
              onChange={(e) => {
                const rawVal = e.target.value.replace(/\D/g, '');
                if (!rawVal) return;
                const val = Math.max(1, Math.min(720, parseInt(rawVal, 10)));
                const duration = val * 60;
                setFocusSession((prev: any) => {
                  const isTimerInProgress = prev.isActive || prev.remainingTime < prev.duration || countdownPhase === 'PAUSED';
                  return { ...prev, duration, remainingTime: isTimerInProgress ? prev.remainingTime : duration };
                });
                triggerSavedBadge();
              }}
              onBlur={(e) => {
                let val = parseInt(e.target.value, 10);
                if (isNaN(val) || val < 1) val = 1;
                if (val > 720) val = 720;
                const duration = val * 60;
                setFocusSession((prev: any) => {
                  const isTimerInProgress = prev.isActive || prev.remainingTime < prev.duration || countdownPhase === 'PAUSED';
                  return { ...prev, duration, remainingTime: isTimerInProgress ? prev.remainingTime : duration };
                });
              }}
              className="w-full bg-slate-50 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          {/* Short Break */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block">
              Short Break (min)
            </label>
            <input 
              type="number" 
              min={1}
              max={720}
              step={1}
              value={Math.floor(breakDuration / 60)}
              onChange={(e) => {
                const rawVal = e.target.value.replace(/\D/g, '');
                if (!rawVal) return;
                const val = Math.max(1, Math.min(720, parseInt(rawVal, 10)));
                setBreakDuration(val * 60);
                updateSettings({ shortBreakDuration: val * 60 });
                triggerSavedBadge();
              }}
              onBlur={(e) => {
                let val = parseInt(e.target.value, 10);
                if (isNaN(val) || val < 1) val = 1;
                if (val > 720) val = 720;
                setBreakDuration(val * 60);
                updateSettings({ shortBreakDuration: val * 60 });
              }}
              className="w-full bg-slate-50 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          {/* Long Break */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block">
              Long Break (min)
            </label>
            <input 
              type="number" 
              min={1}
              max={720}
              step={1}
              value={Math.floor(longBreakDuration / 60)}
              onChange={(e) => {
                const rawVal = e.target.value.replace(/\D/g, '');
                if (!rawVal) return;
                const val = Math.max(1, Math.min(720, parseInt(rawVal, 10)));
                updateSettings({ longBreakDuration: val * 60 });
                triggerSavedBadge();
              }}
              onBlur={(e) => {
                let val = parseInt(e.target.value, 10);
                if (isNaN(val) || val < 1) val = 1;
                if (val > 720) val = 720;
                updateSettings({ longBreakDuration: val * 60 });
              }}
              className="w-full bg-slate-50 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          {/* Sessions before Long Break */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block truncate">
              Sessions before long break
            </label>
            <input 
              type="number" 
              min={1}
              max={20}
              step={1}
              value={longBreakInterval}
              onChange={(e) => {
                const rawVal = e.target.value.replace(/\D/g, '');
                if (!rawVal) return;
                const val = Math.max(1, Math.min(20, parseInt(rawVal, 10)));
                updateSettings({ longBreakInterval: val });
                triggerSavedBadge();
              }}
              onBlur={(e) => {
                let val = parseInt(e.target.value, 10);
                if (isNaN(val) || val < 1) val = 1;
                if (val > 20) val = 20;
                updateSettings({ longBreakInterval: val });
              }}
              className="w-full bg-slate-50 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-zinc-100 outline-none focus:border-emerald-500 transition-colors"
            />
          </div>
        </div>
      </div>

      {/* 2. Auto Start Toggles Card */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between py-1">
          <span className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
            Auto start break after focus
          </span>
          <button 
            type="button"
            onClick={() => {
              updateSettings({ autoStartBreaks: !autoStartBreaks });
              triggerSavedBadge();
            }}
            className={cn(
              "w-10 h-5 rounded-full relative transition-all cursor-pointer shrink-0",
              autoStartBreaks ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
            )}
          >
            <div className={cn(
              "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
              autoStartBreaks ? "left-6" : "left-1"
            )} />
          </button>
        </div>

        <div className="h-px w-full bg-slate-100 dark:bg-zinc-800/80" />

        <div className="flex items-center justify-between py-1">
          <span className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
            Auto start focus after break
          </span>
          <button 
            type="button"
            onClick={() => {
              updateSettings({ autoStartFocus: !autoStartFocus });
              triggerSavedBadge();
            }}
            className={cn(
              "w-10 h-5 rounded-full relative transition-all cursor-pointer shrink-0",
              autoStartFocus ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
            )}
          >
            <div className={cn(
              "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
              autoStartFocus ? "left-6" : "left-1"
            )} />
          </button>
        </div>
      </div>

      {/* 3. Focus Soundscape Card */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Music size={15} className="text-slate-500 dark:text-zinc-400" />
            <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">Focus soundscape</span>
          </div>
          <button 
            type="button"
            onClick={() => {
              const nextVal = !isSoundEnabled;
              updateSettings({ isSoundEnabled: nextVal });
              if (nextVal) {
                increaseUsageScore();
              }
              triggerSavedBadge();
            }}
            className={cn(
              "w-10 h-5 rounded-full relative transition-all cursor-pointer shrink-0",
              isSoundEnabled ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
            )}
          >
            <div className={cn(
              "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
              isSoundEnabled ? "left-6" : "left-1"
            )} />
          </button>
        </div>

        <div className={cn("space-y-3 pt-2 transition-all duration-200", !isSoundEnabled && "opacity-50 pointer-events-none select-none")}>
          {/* Pick sound dropdown + Upload MP3 */}
          <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <select
                  className="w-full bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl p-2.5 text-xs text-slate-800 dark:text-zinc-200 appearance-none font-medium pr-8 outline-none focus:border-emerald-500 transition-colors"
                  value={selectedSound}
                  onChange={(e) => {
                    updateSettings({ selectedSound: e.target.value });
                    triggerSavedBadge();
                  }}
                >
                  <optgroup label="Built-in Sounds">
                    {(['rain', 'fire', 'breeze'] as const).map((sound) => (
                      <option key={sound} value={sound}>{sound}.mp3</option>
                    ))}
                  </optgroup>
                  {customSounds.length > 0 && (
                    <optgroup label="Custom Sounds">
                      {customSounds.map((sound: any) => {
                        const hasExtension = /\.[0-9a-z]+$/i.test(sound.name);
                        const displayName = hasExtension ? sound.name : `${sound.name}.mp3`;
                        return <option key={sound.id} value={sound.id}>{displayName}</option>;
                      })}
                    </optgroup>
                  )}
                </select>
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                  <ChevronDown size={14} />
                </div>
              </div>

              <label className="cursor-pointer font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 border border-slate-200 dark:border-zinc-700 px-3 py-2.5 rounded-xl text-xs text-emerald-600 dark:text-emerald-400 transition-colors shadow-xs flex items-center gap-1 shrink-0">
                <Plus size={12} />
                {t("uploadMp3") || "Upload MP3"}
                <input 
                  type="file" 
                  accept="audio/*" 
                  className="hidden" 
                  onClick={(e) => {
                    if (!isPremium) {
                      e.preventDefault();
                      setShowPremiumModal(true);
                    }
                  }}
                  onChange={async (e) => {
                     const file = e.target.files?.[0];
                     if (!file) return;
                     
                     e.target.value = '';

                     if (file.type.startsWith('audio/') || file.name.endsWith('.mp3') || file.name.endsWith('.wav') || file.name.endsWith('.ogg') || file.name.endsWith('.m4a')) {
                         if (file.size > 15 * 1024 * 1024) {
                             alert('Audio file size is too large. Please upload an MP3 file under 15MB.');
                             return;
                         }
                         try {
                             const arrayBuffer = await file.arrayBuffer();
                             const audioBlob = new Blob([arrayBuffer], { type: file.type || 'audio/mpeg' });
                             const newSound = {
                                 id: `custom-${Date.now()}`,
                                 name: file.name,
                                 data: audioBlob as any
                             };
                             await dbService.saveSound(newSound);
                             setCustomSounds((prev: any) => [...prev, newSound]);
                             updateSettings({ selectedSound: newSound.id });
                             triggerSavedBadge();
                         } catch (err) {
                             console.error("Failed to save audio file:", err);
                             alert("Failed to save custom sound. Browser storage quota may be full.");
                         }
                     }
                  }} 
                />
              </label>

              {selectedSound.startsWith('custom-') && (
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await dbService.deleteSound(selectedSound);
                    setCustomSounds((prev: any) => prev.filter((s: any) => s.id !== selectedSound));
                    updateSettings({ selectedSound: 'rain' });
                    triggerSavedBadge();
                  }}
                  title="Delete custom sound"
                  className="p-2.5 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/20 rounded-xl transition-colors border border-transparent hover:border-rose-100 dark:hover:border-rose-900 shrink-0"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            {/* Volume slider */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600 dark:text-zinc-400">{t('volume') || 'Volume'}</span>
                <span className="text-[10px] font-mono font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-500/20 px-1.5 py-0.5 rounded">
                  {Math.round(soundVolume * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-3 bg-slate-50 dark:bg-zinc-800/80 p-2.5 rounded-xl border border-slate-200 dark:border-zinc-700/80">
                <Volume1 size={15} className={soundVolume === 0 ? "text-zinc-300" : "text-slate-500"} />
                <input 
                  type="range" 
                  min="0" 
                  max="1" 
                  step="0.01"
                  value={soundVolume}
                  onChange={(e) => {
                    updateSettings({ soundVolume: parseFloat(e.target.value) });
                    triggerSavedBadge();
                  }}
                  className="w-full h-1.5 rounded-lg appearance-none cursor-pointer outline-none"
                  style={{
                    background: `linear-gradient(to right, #10b981 0%, #10b981 ${soundVolume * 100}%, ${trackBg} ${soundVolume * 100}%, ${trackBg} 100%)`
                  }}
                />
                <Volume2 size={15} className={soundVolume === 1 ? "text-emerald-500" : "text-slate-500"} />
              </div>
            </div>

            {/* Get from Pixabay link */}
            <div className="pt-1 flex justify-end">
              <a 
                href="https://pixabay.com/sound-effects/search/white-noise/" 
                target="_blank" 
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                get from pixabay ↗
              </a>
            </div>
          </div>
        </div>

      {/* 4. Voice Announcements Card */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
            Voice announcements
          </span>
          <button 
            type="button"
            onClick={() => {
              updateSettings({ isVoiceEnabled: !isVoiceEnabled });
              triggerSavedBadge();
            }}
            className={cn(
              "w-10 h-5 rounded-full relative transition-all cursor-pointer shrink-0",
              isVoiceEnabled ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
            )}
          >
            <div className={cn(
              "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
              isVoiceEnabled ? "left-6" : "left-1"
            )} />
          </button>
        </div>

        <div className={cn("pt-1 space-y-3 transition-all duration-200", !isVoiceEnabled && "opacity-50 pointer-events-none select-none")}>
          <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block">
                Voice Selection
              </label>
              <div className="relative">
                <select
                  className="w-full bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl p-2.5 text-xs text-slate-800 dark:text-zinc-200 appearance-none font-medium pr-8 outline-none focus:border-emerald-500 transition-colors"
                  value={voiceURI}
                  onChange={(e) => {
                    updateSettings({ voiceURI: e.target.value });
                    triggerSavedBadge();
                  }}
                >
                  <option value="">{t('defaultVoice') || 'Default System Voice'}</option>
                  {voices.map((voice: any) => {
                    const id = voice.voiceURI || voice.voiceName;
                    const name = voice.name || voice.voiceName;
                    const lang = voice.lang ? ` (${voice.lang})` : '';
                    return (
                      <option key={id} value={id}>
                        {name}{lang}
                      </option>
                    );
                  })}
                </select>
                <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>

            {/* Voice Volume slider */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600 dark:text-zinc-400">Volume</span>
                <span className="text-[10px] font-mono font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-500/20 px-1.5 py-0.5 rounded">
                  {Math.round(voiceVolume * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-3 bg-slate-50 dark:bg-zinc-800/80 p-2.5 rounded-xl border border-slate-200 dark:border-zinc-700/80">
                <Volume1 size={15} className={voiceVolume === 0 ? "text-zinc-300" : "text-slate-500"} />
                <input 
                  type="range" 
                  min="0" 
                  max="1" 
                  step="0.05"
                  value={voiceVolume}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    updateSettings({ voiceVolume: val });
                    triggerSavedBadge();
                  }}
                  className="w-full h-1.5 rounded-lg appearance-none cursor-pointer outline-none"
                  style={{
                    background: `linear-gradient(to right, #10b981 0%, #10b981 ${voiceVolume * 100}%, ${trackBg} ${voiceVolume * 100}%, ${trackBg} 100%)`
                  }}
                />
                <Volume2 size={15} className={voiceVolume === 1 ? "text-emerald-500" : "text-slate-500"} />
              </div>
            </div>
          </div>
        </div>

      {/* 5. Block All Sites Except Card */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldOff size={15} className="text-slate-500 dark:text-zinc-400" />
            <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
              Block all sites except
            </span>
          </div>
          <button 
            type="button"
            onClick={() => {
              updateSettings({ isBlockAllExceptEnabled: !isBlockAllExceptEnabled });
              triggerSavedBadge();
            }}
            className={cn(
              "w-10 h-5 rounded-full relative transition-all cursor-pointer shrink-0",
              isBlockAllExceptEnabled ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
            )}
          >
            <div className={cn(
              "absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-all",
              isBlockAllExceptEnabled ? "left-6" : "left-1"
            )} />
          </button>
        </div>

        <div className={cn("space-y-2 pt-1 transition-all duration-200", !isBlockAllExceptEnabled && "opacity-50 pointer-events-none select-none")}>
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
              Allowlist
            </label>
            {isBlockAllExceptEnabled && focusAllowedSites.length === 0 && (
              <span className="text-[10px] font-bold text-rose-500 uppercase animate-pulse">
                {t('requiredForStrictMode') || 'Required'}
              </span>
            )}
          </div>
          <textarea 
            value={allowedSitesText !== null ? allowedSitesText : focusAllowedSites.join('\n')}
            onChange={(e) => {
              setAllowedSitesText(e.target.value);
              triggerSavedBadge();
            }}
            onBlur={() => {
              const parsed = (allowedSitesText ?? focusAllowedSites.join('\n'))
                .split('\n')
                .map(s => s.trim())
                .filter(Boolean);
              updateSettings({ focusAllowedSites: parsed });
              setAllowedSitesText(null);
            }}
            placeholder={t("slackNotionPlaceholder") || "slack.com\nnotion.so\ngithub.com"}
            className="w-full h-24 bg-slate-50 dark:bg-zinc-800/80 p-3 rounded-xl border border-slate-200 dark:border-zinc-700/80 text-xs font-mono outline-none focus:border-emerald-500 transition-colors resize-none text-slate-800 dark:text-zinc-200"
          />
          <p className="text-[11px] text-slate-400 dark:text-zinc-500 italic">
            {t("allowedSitesDesc") || "Enter domain names (one per line) that remain allowed during focus mode."}
          </p>
        </div>
      </div>
    </div>
  );
};

return (
  <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 flex flex-col items-center pb-20">
    <div className="w-full flex bg-slate-200 dark:bg-zinc-800 p-1 rounded-2xl">
      {(['Pomodoro', 'History', 'Settings'] as const).map(tab => (
        <button
          key={tab}
          onClick={() => setDeepWorkTab(tab)}
          className={cn(
            "flex-1 py-2 text-xs font-black uppercase tracking-widest rounded-xl transition-all",
            deepWorkTab === tab 
              ? "bg-white dark:bg-zinc-700 text-slate-800 dark:text-white shadow-sm" 
              : "text-slate-500 hover:text-slate-600"
          )}
        >
          {tab === 'History' ? (t('historyTab') || 'History') : tab === 'Settings' ? (t('settingsTab') || 'Settings') : (t('pomodoroTab') || 'Pomodoro')}</button>
      ))}
    </div>

    {deepWorkTab === 'Pomodoro' && renderPomodoro()}
    {deepWorkTab === 'History' && <HistorySubtab onSwitchToPomodoro={() => setDeepWorkTab('Pomodoro')} />}
    {deepWorkTab === 'Settings' && renderSettings()}
  </div>
);
};
