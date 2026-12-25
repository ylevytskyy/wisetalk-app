import { createInstance } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

import { en } from './en';
import type { Resources } from './resources';
import { uk } from './uk';

export const LANGUAGES = ['uk', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: Resources };
  }
}

/** Ukrainian unless the device says English: the app only serves +380 numbers. */
export function detectLanguage(locale: string | undefined = safeLocale()): Language {
  return locale?.toLowerCase().startsWith('en') ? 'en' : 'uk';
}

function safeLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export const i18n = createInstance();

// Resources are inline, so init finishes synchronously and the first render already has text.
void i18n.use(initReactI18next).init({
  resources: { uk: { translation: uk }, en: { translation: en } },
  lng: detectLanguage(),
  fallbackLng: 'uk',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export function setLanguage(language: Language): Promise<unknown> {
  return i18n.changeLanguage(language);
}

/** `t` and the current language; components re-render when the language changes. */
export function useT() {
  const { t, i18n: instance } = useTranslation('translation', { i18n });
  return { t, language: instance.language };
}
