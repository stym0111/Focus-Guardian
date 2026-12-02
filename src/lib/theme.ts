export type ThemePreference = 'light' | 'dark' | 'system';

export const THEME_CACHE_KEY = 'focus_guardian_theme';

export function normalizeThemePreference(value: unknown): ThemePreference {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return 'dark';
}

export function resolveIsDarkTheme(theme: ThemePreference): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return true;
}

export function applyThemeToDocument(theme: ThemePreference): boolean {
  const isDark = resolveIsDarkTheme(theme);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }
  return isDark;
}

export function readCachedTheme(): ThemePreference {
  try {
    if (typeof localStorage !== 'undefined') {
      return normalizeThemePreference(localStorage.getItem(THEME_CACHE_KEY));
    }
  } catch {
    // Ignore storage access errors
  }
  return 'dark';
}

export function cacheTheme(theme: ThemePreference): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_CACHE_KEY, theme);
    }
  } catch {
    // Ignore storage quota/access errors
  }
}
