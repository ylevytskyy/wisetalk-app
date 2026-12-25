import { PinInput, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';

import { useAuth } from '../context';
import { useT } from '../i18n';
import { errorKeyOf, type ErrorKey } from './errors';
import { AuthScreen, ErrorLine } from './Layout';

const PIN = /^[0-9]{6}$/;

/** Optional third step, after the Device is registered: set a Registration Lock PIN or skip. */
export function PinSetupStep({ onDone }: { onDone: () => void }) {
  const { t } = useT();
  const auth = useAuth();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<ErrorKey>();
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!PIN.test(pin)) return setError('INVALID_PIN_FORMAT');
    if (pin !== again) return setError('PIN_MISMATCH');
    setError(undefined);
    setBusy(true);
    try {
      await auth.setPin(pin);
      onDone();
    } catch (err) {
      setError(errorKeyOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthScreen testID="pin-screen">
      <Stack gap="sm">
        <Text variant="title">{t('pinSetup.title')}</Text>
        <Text tone="textSecondary">{t('pinSetup.subtitle')}</Text>
      </Stack>
      <PinInput value={pin} onChangeText={setPin} accessibilityLabel={t('pinSetup.pinLabel')} testID="pin-input" />
      <PinInput value={again} onChangeText={setAgain} accessibilityLabel={t('pinSetup.confirmLabel')} onSubmitEditing={() => void submit()} returnKeyType="done" testID="pin-confirm-input" />
      <ErrorLine error={error} />
      <Pressable accessibilityLabel={t('pinSetup.submit')} busy={busy} onPress={() => void submit()} testID="pin-submit">
        <Text variant="bodyStrong" tone="textOnAccent">
          {t('pinSetup.submit')}
        </Text>
      </Pressable>
      <Pressable tone="plain" accessibilityLabel={t('pinSetup.skip')} onPress={onDone} testID="pin-skip">
        <Text tone="accent">{t('pinSetup.skip')}</Text>
      </Pressable>
    </AuthScreen>
  );
}
