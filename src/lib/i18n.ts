import { translations } from './i18nMessages';

type AppLocale = keyof typeof translations;
export const uiLanguages = {
  en: 'English',
  ar: 'العربية',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  ru: 'Русский',
  zh_CN: '中文（简体）',
} satisfies Record<AppLocale | 'en', string>;
export type UiLanguage = 'auto' | keyof typeof uiLanguages;

let uiLanguage: UiLanguage = 'auto';

function normalizeLocale(locale: string): AppLocale | 'en' {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  if (language === 'zh') return 'zh_CN';
  return language && Object.hasOwn(uiLanguages, language) ? language as keyof typeof uiLanguages : 'en';
}

function currentLocale(): AppLocale | 'en' {
  if (uiLanguage !== 'auto') return uiLanguage;

  const extensionLanguage = (() => {
    try {
      return typeof browser !== 'undefined' ? browser.i18n?.getUILanguage?.() : undefined;
    } catch {
      return undefined;
    }
  })();

  const navigatorLanguage = (() => {
    try {
      return typeof navigator !== 'undefined' ? navigator.language : undefined;
    } catch {
      return undefined;
    }
  })();

  for (const candidate of [extensionLanguage, navigatorLanguage]) {
    if (!candidate) continue;
    const locale = normalizeLocale(candidate);
    if (locale !== 'en') return locale;
  }
  return 'en';
}

export function setUiLanguage(language?: string): void {
  uiLanguage = language && Object.hasOwn(uiLanguages, language) ? language as UiLanguage : 'auto';
  // The background also uses this catalog for native menus, without a DOM.
  if (typeof document !== 'undefined') {
    const locale = currentLocale();
    document.documentElement.lang = locale.replace('_', '-');
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    if (location.pathname === '/options.html') document.title = t('ArchiveBox Options');
  }
}

// keyof on the union only admits messages present in every language.
export function t(englishText: keyof (typeof translations)[AppLocale], ...substitutions: Array<number | string>): string {
  const locale = currentLocale();
  const messages = locale === 'en' ? undefined : translations[locale];
  const message = messages && Object.hasOwn(messages, englishText) ? messages[englishText] : englishText;
  // A tag or URL can itself contain $1 or $&. Insert it literally, only once.
  if (!substitutions.length) return message;
  return message.replace(/\$(\d+)/g, (match, index) => String(substitutions[Number(index) - 1] ?? match));
}
