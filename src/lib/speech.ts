import { Settings } from '../types';
import { dbService } from '../services/db';

// Import JSON locales directly for full i18n support in web and extension environments
import enMessages from '../../_locales/en/messages.json';
import esMessages from '../../_locales/es/messages.json';
import deMessages from '../../_locales/de/messages.json';
import hiMessages from '../../_locales/hi/messages.json';
import jaMessages from '../../_locales/ja/messages.json';
import koMessages from '../../_locales/ko/messages.json';
import frMessages from '../../_locales/fr/messages.json';
import ptMessages from '../../_locales/pt/messages.json';
import itMessages from '../../_locales/it/messages.json';
import nlMessages from '../../_locales/nl/messages.json';
import plMessages from '../../_locales/pl/messages.json';
import trMessages from '../../_locales/tr/messages.json';
import zhTWMessages from '../../_locales/zh_TW/messages.json';
import ruMessages from '../../_locales/ru/messages.json';
import ptBRMessages from '../../_locales/pt_BR/messages.json';
import enAUMessages from '../../_locales/en_AU/messages.json';
import enGBMessages from '../../_locales/en_GB/messages.json';

const localeMessages: Record<string, any> = {
  en: enMessages,
  es: esMessages,
  de: deMessages,
  fr: frMessages,
  hi: hiMessages,
  ja: jaMessages,
  ko: koMessages,
  pt: ptMessages,
  it: itMessages,
  nl: nlMessages,
  pl: plMessages,
  tr: trMessages,
  zh_TW: zhTWMessages,
  ru: ruMessages,
  pt_BR: ptBRMessages,
  en_AU: enAUMessages,
  en_GB: enGBMessages,
};

const LANG_TAG_MAP: Record<string, string> = {
  en: 'en-US',
  en_AU: 'en-AU',
  en_GB: 'en-GB',
  es: 'es-ES',
  de: 'de-DE',
  fr: 'fr-FR',
  hi: 'hi-IN',
  ja: 'ja-JP',
  ko: 'ko-KR',
  pt: 'pt-PT',
  pt_BR: 'pt-BR',
  it: 'it-IT',
  nl: 'nl-NL',
  pl: 'pl-PL',
  tr: 'tr-TR',
  zh_TW: 'zh-TW',
  ru: 'ru-RU',
};

let cachedAppLanguage = 'en';

export const updateCachedAppLanguage = async (): Promise<string> => {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem('app_language');
    if (saved && localeMessages[saved]) {
      cachedAppLanguage = saved;
      return saved;
    }
  }
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      const res = await new Promise<any>((resolve) => chrome.storage.local.get('app_language', resolve));
      if (res && res.app_language && localeMessages[res.app_language]) {
        cachedAppLanguage = res.app_language;
        return res.app_language;
      }
    } catch (e) {}
  }
  if (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getUILanguage) {
    const uiLang = chrome.i18n.getUILanguage().replace('-', '_');
    if (localeMessages[uiLang]) { cachedAppLanguage = uiLang; return uiLang; }
    const prefix = uiLang.split('_')[0];
    if (localeMessages[prefix]) { cachedAppLanguage = prefix; return prefix; }
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    const navLang = navigator.language.replace('-', '_');
    if (localeMessages[navLang]) { cachedAppLanguage = navLang; return navLang; }
    const prefix = navLang.split('_')[0];
    if (localeMessages[prefix]) { cachedAppLanguage = prefix; return prefix; }
  }
  cachedAppLanguage = 'en';
  return 'en';
};

if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.app_language && changes.app_language.newValue) {
      const newLang = changes.app_language.newValue as string;
      if (localeMessages[newLang]) {
        cachedAppLanguage = newLang;
      }
    }
  });
}

updateCachedAppLanguage();

export const getCurrentAppLanguage = (): string => {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem('app_language');
    if (saved && localeMessages[saved]) return saved;
  }
  return cachedAppLanguage;
};

const getLocMsg = (key: string, subs?: any[], targetLang?: string): string => {
  const lang = targetLang || getCurrentAppLanguage();
  const messages = localeMessages[lang] || localeMessages.en;
  
  let msgObj = messages[key];
  if (!msgObj || !msgObj.message) {
    msgObj = localeMessages.en[key] || { message: key };
  }
  
  let msg = msgObj.message;
  
  if (subs && subs.length > 0) {
    msg = msg
      .replace('{duration}', String(subs[0]))
      .replace('{count}', String(subs[0]))
      .replace('$DURATION$', String(subs[0]))
      .replace('$COUNT$', String(subs[0]));
  }
  
  return msg;
};

let speechQueue: string[] = [];
let isSpeaking = false;
let voicesLoaded = false;
let availableVoices: any[] = [];
let ttsEnabled = typeof chrome !== 'undefined' && chrome.tts;

if (ttsEnabled) {
  chrome.tts.getVoices((voices) => {
    availableVoices = voices;
    voicesLoaded = true;
  });
} else if (typeof window !== 'undefined' && window.speechSynthesis) {
  const loadVoices = () => {
    availableVoices = window.speechSynthesis.getVoices();
    if (availableVoices.length > 0) {
      voicesLoaded = true;
    }
  };
  
  loadVoices();
  if (window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }
}

export const getAvailableVoices = (): any[] => {
  return availableVoices;
};

const playNextInQueue = async () => {
  if (isSpeaking || speechQueue.length === 0) {
    return;
  }

  const text = speechQueue.shift();
  if (!text) return;

  isSpeaking = true;

  try {
    await updateCachedAppLanguage();
    const currentLang = getCurrentAppLanguage();
    const langPrefix = currentLang.split('_')[0].toLowerCase();
    const targetLangTag = LANG_TAG_MAP[currentLang] || currentLang;

    const settings = await dbService.getSettings();
    
    if (!settings.isVoiceEnabled) {
      isSpeaking = false;
      playNextInQueue();
      return;
    }

    let selectedVoice: any;
    if (settings.voiceURI) {
      selectedVoice = availableVoices.find(v => (v.voiceURI || v.voiceName) === settings.voiceURI);
    }
    
    if (!selectedVoice) {
      const langVoices = availableVoices.filter(v => (v.lang || '').toLowerCase().startsWith(langPrefix));
      selectedVoice = langVoices.find(v => (v.name || v.voiceName || '').includes('Google') || (v.name || v.voiceName || '').includes('Natural')) || 
                      langVoices[0] || 
                      availableVoices.find(v => (v.name || v.voiceName || '').includes('Google')) ||
                      availableVoices[0];
    }

    const volume = settings.voiceVolume ?? 0.8;

    if (ttsEnabled) {
      const options: any = {
        volume: volume,
        lang: selectedVoice?.lang || targetLangTag,
        onEvent: (event: any) => {
          if (event.type === 'end' || event.type === 'error' || event.type === 'interrupted' || event.type === 'cancelled') {
            isSpeaking = false;
            playNextInQueue();
          }
        }
      };
      if (selectedVoice) {
        options.voiceName = selectedVoice.voiceName;
      }
      chrome.tts.speak(text, options);
    } else if (typeof window !== 'undefined' && window.speechSynthesis) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = selectedVoice?.lang || targetLangTag;
      if (selectedVoice) {
        utterance.voice = selectedVoice;
      }
      utterance.volume = volume;
      utterance.onend = () => {
        isSpeaking = false;
        playNextInQueue();
      };
      utterance.onerror = (e) => {
        console.error('Speech synthesis error:', e);
        isSpeaking = false;
        playNextInQueue();
      };
      window.speechSynthesis.speak(utterance);
    } else {
      isSpeaking = false;
      playNextInQueue();
    }
  } catch (error) {
    console.error('Failed to get settings for speech:', error);
    isSpeaking = false;
    playNextInQueue();
  }
};

export const formatDurationForSpeech = (totalSeconds: number, targetLang?: string): string => {
  const lang = targetLang || getCurrentAppLanguage();
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts = [];
  if (hours > 0) parts.push(getLocMsg(hours > 1 ? 'speechHours' : 'speechHour', [hours], lang));
  if (minutes > 0) parts.push(getLocMsg(minutes > 1 ? 'speechMinutes' : 'speechMinute', [minutes], lang));
  if (seconds > 0) parts.push(getLocMsg(seconds > 1 ? 'speechSeconds' : 'speechSecond', [seconds], lang));

  return parts.join(' ');
};

export const clearSpeechQueue = () => {
  speechQueue = [];
  if (ttsEnabled) {
    chrome.tts.stop();
  } else if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  isSpeaking = false;
};

export const speak = (text: string, clearQueue = false) => {
  if (clearQueue) {
    clearSpeechQueue();
  }
  
  if (speechQueue.length > 5) {
    speechQueue = speechQueue.slice(-5);
  }

  speechQueue.push(text);
  playNextInQueue();
};

export const speechMessages = {
  startingFocus: (durationInSeconds: number) => {
    const lang = getCurrentAppLanguage();
    const formatted = formatDurationForSpeech(durationInSeconds, lang);
    return getLocMsg('speechStartingFocus', [formatted], lang);
  },
  
  focusEndingSoon: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechFocusEndingSoon', [], lang);
  },
    
  focusCompleted: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechFocusCompleted', [], lang);
  },
    
  focusExtended: (extendMinutes: number) => {
    const lang = getCurrentAppLanguage();
    const minText = getLocMsg(extendMinutes > 1 ? 'speechMinutes' : 'speechMinute', [extendMinutes], lang);
    return getLocMsg('speechFocusExtended', [minText], lang);
  },
    
  shortBreakStarted: (durationInSeconds: number) => {
    const lang = getCurrentAppLanguage();
    const formatted = formatDurationForSpeech(durationInSeconds, lang);
    return getLocMsg('speechShortBreakStarted', [formatted], lang);
  },
    
  longBreakStarted: (durationInSeconds: number) => {
    const lang = getCurrentAppLanguage();
    const formatted = formatDurationForSpeech(durationInSeconds, lang);
    return getLocMsg('speechLongBreakStarted', [formatted], lang);
  },
    
  breakEndedStartNext: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechBreakEndedStartNext', [], lang);
  },
    
  breakEndedReminder: (durationInSeconds: number) => {
    const lang = getCurrentAppLanguage();
    const formatted = formatDurationForSpeech(durationInSeconds, lang);
    return getLocMsg('speechBreakEndedReminder', [formatted], lang);
  },
    
  focusPaused: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechFocusPaused', [], lang);
  },
    
  focusResumed: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechFocusResumed', [], lang);
  },
    
  focusCancelled: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechFocusCancelled', [], lang);
  },
    
  timerReset: () => {
    const lang = getCurrentAppLanguage();
    return getLocMsg('speechTimerReset', [], lang);
  }
};

