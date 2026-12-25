import { PhoneInput, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';

import { useAuth } from '../context';
import { useT } from '../i18n';
import { validatePhone } from '../phone';
import { errorKeyOf, type ErrorKey } from './errors';
import { AuthScreen, ErrorLine } from './Layout';
import { LanguageSwitch } from './LanguageSwitch';
import { NoticeBanner } from './NoticeBanner';

/** First step: the phone number. Moves on once a code was requested; the number waits in the AuthService for the next step. */
export function PhoneStep({ onCodeSent }: { onCodeSent: () => void }) {
  const { t } = useT();
  const auth = useAuth();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<ErrorKey>();
  const [busy, setBusy] = useState(false);

  async function submit() {
    const invalid = validatePhone(phone);
    if (invalid !== null) return setError(invalid);
    setError(undefined);
    setBusy(true);
    try {
      await auth.requestCode(phone);
      onCodeSent();
    } catch (err) {
      setError(errorKeyOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthScreen testID="phone-screen">
      <LanguageSwitch />
      <NoticeBanner />
      <Stack gap="sm">
        <Text variant="title">{t('phone.title')}</Text>
        <Text tone="textSecondary">{t('phone.subtitle')}</Text>
      </Stack>
      <PhoneInput
        value={phone}
        onChangeText={setPhone}
        accessibilityLabel={t('phone.label')}
        placeholder={t('phone.placeholder')}
        onSubmitEditing={() => void submit()}
        returnKeyType="send"
        testID="phone-input"
        autoFocus
      />
      <ErrorLine error={error} />
      <Pressable accessibilityLabel={t('phone.submit')} busy={busy} onPress={() => void submit()} testID="phone-submit">
        <Text variant="bodyStrong" tone="textOnAccent">
          {t('phone.submit')}
        </Text>
      </Pressable>
    </AuthScreen>
  );
}
