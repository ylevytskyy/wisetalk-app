import { createInstance } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

import { en } from './en';
import type { CallsResources } from './resources';
import { uk } from './uk';

export const CALLS_LANGUAGES = ['uk', 'en'] as const;
export type CallsLanguage = (typeof CALLS_LANGUAGES)[number];

/** Ukrainian unless the device says English: the app serves +380 numbers. */
export function detectCallsLanguage(locale: string | undefined = safeLocale()): CallsLanguage {
  return locale?.toLowerCase().startsWith('en') ? 'en' : 'uk';
}

function safeLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export const callsI18n = createInstance();

void callsI18n.use(initReactI18next).init({
  resources: { uk: { calls: uk }, en: { calls: en } },
  defaultNS: 'calls',
  ns: ['calls'],
  lng: detectCallsLanguage(),
  fallbackLng: 'uk',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export function setCallsLanguage(language: CallsLanguage): Promise<unknown> {
  return callsI18n.changeLanguage(language);
}

type LeafKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type CallsTranslationKey = LeafKeys<CallsResources>;

/** Typed `t` and current language for call screens; re-renders when language changes. */
export function useCallsT() {
  const { i18n } = useTranslation(undefined, { i18n: callsI18n });
  const rawT = i18n.t as unknown as (key: string, params?: Record<string, string | number>) => string;
  const typedT = (key: CallsTranslationKey, params?: Record<string, string | number>): string => rawT(key, params);
  return { t: typedT, language: i18n.language };
}
