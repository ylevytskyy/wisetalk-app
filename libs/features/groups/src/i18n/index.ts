import { createInstance } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

import { en } from './en';
import type { GroupsResources } from './resources';
import { uk } from './uk';

export const GROUPS_LANGUAGES = ['uk', 'en'] as const;
export type GroupsLanguage = (typeof GROUPS_LANGUAGES)[number];

/** Ukrainian unless the device says English: the app serves +380 numbers. */
export function detectGroupsLanguage(locale: string | undefined = safeLocale()): GroupsLanguage {
  return locale?.toLowerCase().startsWith('en') ? 'en' : 'uk';
}

function safeLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export const groupsI18n = createInstance();

void groupsI18n.use(initReactI18next).init({
  resources: { uk: { groups: uk }, en: { groups: en } },
  defaultNS: 'groups',
  ns: ['groups'],
  lng: detectGroupsLanguage(),
  fallbackLng: 'uk',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export function setGroupsLanguage(language: GroupsLanguage): Promise<unknown> {
  return groupsI18n.changeLanguage(language);
}

type LeafKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type GroupsTranslationKey = LeafKeys<GroupsResources>;

/** Typed `t` and current language for group screens; re-renders when language changes. */
export function useGroupsT() {
  const { i18n } = useTranslation(undefined, { i18n: groupsI18n });
  const rawT = i18n.t as unknown as (key: string, params?: Record<string, string | number>) => string;
  const typedT = (key: GroupsTranslationKey, params?: Record<string, string | number>): string => rawT(key, params);
  return { t: typedT, language: i18n.language };
}
