import { createInstance } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

import { en } from './en';
import type { ChatResources } from './resources';
import { uk } from './uk';

export const CHAT_LANGUAGES = ['uk', 'en'] as const;
export type ChatLanguage = (typeof CHAT_LANGUAGES)[number];

/** Ukrainian unless the device says English: the app serves +380 numbers. */
export function detectChatLanguage(locale: string | undefined = safeLocale()): ChatLanguage {
  return locale?.toLowerCase().startsWith('en') ? 'en' : 'uk';
}

function safeLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export const chatI18n = createInstance();

// Resources are inline, so init finishes synchronously and the first render already has text.
void chatI18n.use(initReactI18next).init({
  resources: { uk: { chat: uk }, en: { chat: en } },
  defaultNS: 'chat',
  ns: ['chat'],
  lng: detectChatLanguage(),
  fallbackLng: 'uk',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export function setChatLanguage(language: ChatLanguage): Promise<unknown> {
  return chatI18n.changeLanguage(language);
}

type LeafKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type ChatTranslationKey = LeafKeys<ChatResources>;

/** Typed `t` and current language for chat screens; re-renders when language changes. */
export function useChatT() {
  const { i18n } = useTranslation(undefined, { i18n: chatI18n });
  const rawT = i18n.t as unknown as (key: string, params?: Record<string, string | number>) => string;
  const typedT = (key: ChatTranslationKey, params?: Record<string, string | number>): string => rawT(key, params);
  return { t: typedT, language: i18n.language };
}
