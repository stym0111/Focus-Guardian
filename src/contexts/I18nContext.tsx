import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

// Import our existing Chrome _locales JSON files natively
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

const locales = {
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
};

type LanguageCode = keyof typeof locales;

interface I18nContextType {
  t: (key: string, placeholders?: Record<string, string>) => string;
  language: LanguageCode;
  setLanguage: (lang: LanguageCode) => void;
  availableLanguages: { code: LanguageCode; label: string }[];
}

const I18nContext = createContext<I18nContextType | undefined>(undefined);

export const availableLanguages: { code: LanguageCode; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'de', label: 'Deutsch' },
  { code: 'fr', label: 'Français' },
  { code: 'pt', label: 'Português' },
  { code: 'it', label: 'Italiano' },
  { code: 'nl', label: 'Nederlands' },
  { code: 'pl', label: 'Polski' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'zh_TW', label: '繁體中文' },
  { code: 'ru', label: 'Русский' },
  { code: 'pt_BR', label: 'Br Português' },
];

export const I18nProvider: React.FC<{children: React.ReactNode}> = ({ children }) => {
  const [language, setLanguageState] = useState<LanguageCode>('en');
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    const initLang = async () => {
      let initialLang: LanguageCode = 'en';
      
      const savedLang = localStorage.getItem('app_language') as LanguageCode;
      const browserLang = navigator.language.split('-')[0] as LanguageCode;
      
      if (typeof chrome !== 'undefined' && chrome.storage) {
         try {
           const result = await chrome.storage.local.get('app_language');
           if (result.app_language && locales[result.app_language as LanguageCode]) {
             initialLang = result.app_language as LanguageCode;
           } else if (savedLang && locales[savedLang]) {
             initialLang = savedLang;
           } else if (locales[browserLang as LanguageCode]) {
             initialLang = browserLang as LanguageCode;
           }
         } catch (e) {
           if (savedLang && locales[savedLang]) initialLang = savedLang;
           else if (locales[browserLang as LanguageCode]) initialLang = browserLang as LanguageCode;
         }
      } else {
         if (savedLang && locales[savedLang]) {
           initialLang = savedLang;
         } else if (locales[browserLang as LanguageCode]) {
           initialLang = browserLang as LanguageCode;
         }
      }

      setLanguageState(initialLang);
      document.documentElement.lang = initialLang;
      setIsReady(true);
    };

    initLang();

    const listener = (changes: any, areaName: string) => {
      if (areaName === 'local' && changes.app_language) {
        const newLang = changes.app_language.newValue as LanguageCode;
        if (locales[newLang]) {
          setLanguageState(newLang);
          localStorage.setItem('app_language', newLang);
          document.documentElement.lang = newLang;
        }
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.onChanged.addListener(listener);
    }

    return () => {
      if (typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.onChanged.removeListener(listener);
      }
    };
  }, []);

  const setLanguage = useCallback((lang: LanguageCode) => {
    setLanguageState(lang);
    localStorage.setItem('app_language', lang);
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.set({ app_language: lang });
    }
    document.documentElement.lang = lang;
  }, []);

  const t = useCallback((key: string, placeholders?: Record<string, string>) => {
    const messages = locales[language] || locales.en;
    
    // We expect Chrome's format: { "key": { "message": "Translation string" } }
    let messageObj = (messages as any)[key];
    
    if (!messageObj || !messageObj.message) {
      // Fallback to English if missing
      messageObj = (locales.en as any)[key] || { message: key };
    }

    let messageOutput = messageObj.message;

    if (placeholders) {
       // Replace $KEY$ and {KEY} placeholders 
       Object.entries(placeholders).forEach(([k, v]) => {
          messageOutput = messageOutput
            .replace(new RegExp(`\\$${k}\\$`, 'gi'), v)
            .replace(new RegExp(`\\{${k}\\}`, 'gi'), v);
       });
    }

    return messageOutput;
  }, [language]);

  if (!isReady) return null; // Prevent hydration mismatch

  return (
    <I18nContext.Provider value={{ t, language, setLanguage, availableLanguages }}>
      {children}
    </I18nContext.Provider>
  );
};

export const useTranslation = () => {
  const context = useContext(I18nContext);
  if (context === undefined) {
    throw new Error('useTranslation must be used within an I18nProvider');
  }
  return context;
};
