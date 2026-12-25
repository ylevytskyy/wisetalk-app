import { PinInput, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';

import { useAuth, useAuthState } from '../context';
import { useT } from '../i18n';
import { errorKeyOf, type ErrorKey } from './errors';
import { ErrorLine } from './Layout';

/**
 * Asks for the Registration Lock PIN again once the reminder interval has passed (R4). Never blocks: Skip is always there and
 * records the skip, so the next reminder comes after another interval. Renders nothing when no reminder is due.
 */
export function PinReminder() {
  const { t } = useT();
  const auth = useAuth();
  const { pinReminderDue } = useAuthState();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<ErrorKey>();
  const [busy, setBusy] = useState(false);

  if (!pinReminderDue) return null;

  async function check() {
    setError(undefined);
    setBusy(true);
    try {
      await auth.confirmPin(pin);
      setPin('');
    } catch (err) {
      setError(errorKeyOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack testID="pin-reminder" tone="surface" radius="md" padding="lg" gap="md">
      <Text variant="heading">{t('pinReminder.title')}</Text>
      <Text tone="textSecondary">{t('pinReminder.subtitle')}</Text>
      <PinInput value={pin} onChangeText={setPin} accessibilityLabel={t('pinReminder.label')} onSubmitEditing={() => void check()} returnKeyType="done" testID="reminder-pin-input" />
      <ErrorLine error={error} />
      <Pressable accessibilityLabel={t('pinReminder.submit')} busy={busy} onPress={() => void check()} testID="reminder-submit">
        <Text variant="bodyStrong" tone="textOnAccent">
          {t('pinReminder.submit')}
        </Text>
      </Pressable>
      <Pressable tone="plain" accessibilityLabel={t('pinReminder.skip')} onPress={() => void auth.deferPinReminder()} testID="reminder-skip">
        <Text tone="accent">{t('pinReminder.skip')}</Text>
      </Pressable>
    </Stack>
  );
}
