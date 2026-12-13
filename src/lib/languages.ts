export const SUPPORTED_LANGUAGES = [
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
] as const;

export type SupportedLanguageCode = (typeof SUPPORTED_LANGUAGES)[number]['code'];

const LANGUAGE_MAP = new Map<string, SupportedLanguageCode>(
  SUPPORTED_LANGUAGES.flatMap((lang) => [
    [lang.code.toLowerCase(), lang.code],
    [lang.label.toLowerCase(), lang.code],
  ])
);

const LANGUAGE_ALIASES: Record<string, SupportedLanguageCode> = {
  english: 'en',
  spanish: 'es',
  espanol: 'es',
  german: 'de',
  deutsch: 'de',
  french: 'fr',
  francais: 'fr',
  portuguese: 'pt',
  portugues: 'pt',
  'brazilian portuguese': 'pt_BR',
  italian: 'it',
  italiano: 'it',
  dutch: 'nl',
  nederlands: 'nl',
  polish: 'pl',
  polski: 'pl',
  turkish: 'tr',
  turkce: 'tr',
  hindi: 'hi',
  japanese: 'ja',
  korean: 'ko',
  chinese: 'zh_TW',
  'traditional chinese': 'zh_TW',
  russian: 'ru',
};

export function resolveLanguageCode(input: string): SupportedLanguageCode | null {
  const cleaned = input.trim().toLowerCase();
  if (!cleaned) return null;
  if (LANGUAGE_MAP.has(cleaned)) return LANGUAGE_MAP.get(cleaned)!;
  if (LANGUAGE_ALIASES[cleaned]) return LANGUAGE_ALIASES[cleaned];
  return null;
}
