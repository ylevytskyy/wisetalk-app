import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';

import { LANGUAGES, setLanguage, useT } from '../i18n';

/** Two buttons, each named in its own language; the current one is marked selected. */
export function LanguageSwitch() {
  const { t, language } = useT();
  return (
    <Stack direction="row" gap="sm" align="center" testID="language-switch">
      {LANGUAGES.map((code) => (
        <Pressable key={code} tone="plain" selected={language === code} accessibilityLabel={t(`language.${code}`)} onPress={() => void setLanguage(code)} testID={`language-${code}`}>
          <Text variant="label">
            {t(`language.${code}`)}
          </Text>
        </Pressable>
      ))}
    </Stack>
  );
}
