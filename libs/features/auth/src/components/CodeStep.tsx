import { CodeInput, PinInput, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';

import { useAuth, useAuthState } from '../context';
import { useT } from '../i18n';
import { errorKeyOf, type ErrorKey } from './errors';
import { AuthScreen, ErrorLine } from './Layout';

/**
 * Second step: the one-time code. When the number has a Registration Lock the server answers PIN_REQUIRED; the same step then asks
 * for the PIN and sends it with the same code (the code is not spent by a refused attempt).
 */
export function CodeStep({ onRegistered, onBack }: { onRegistered: () => void; onBack: () => void }) {
  const { t } = useT();
  const auth = useAuth();
  const { pendingPhone } = useAuthState();
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [needsPin, setNeedsPin] = useState(false);
  const [error, setError] = useState<ErrorKey>();
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError(undefined);
    setBusy(true);
    try {
      await auth.verifyCode(code, needsPin ? pin : undefined);
      onRegistered();
    } catch (err) {
      const key = errorKeyOf(err);
      if (key === 'PIN_REQUIRED') setNeedsPin(true);
      else setError(key);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthScreen testID="code-screen">
      {needsPin ? (
        <>
          <Stack gap="sm">
            <Text variant="title">{t('code.pinTitle')}</Text>
            <Text tone="textSecondary">{t('code.pinSubtitle')}</Text>
          </Stack>
          <PinInput value={pin} onChangeText={setPin} accessibilityLabel={t('code.pinLabel')} onSubmitEditing={() => void submit()} returnKeyType="done" testID="pin-input" autoFocus />
        </>
      ) : (
        <>
          <Stack gap="sm">
            <Text variant="title">{t('code.title')}</Text>
            <Text tone="textSecondary">{t('code.subtitle', { phone: pendingPhone ?? '' })}</Text>
          </Stack>
          <CodeInput
            value={code}
            onChangeText={setCode}
            accessibilityLabel={t('code.label')}
            placeholder={t('code.placeholder')}
            onSubmitEditing={() => void submit()}
            returnKeyType="done"
            testID="code-input"
            autoFocus
          />
        </>
      )}
      <ErrorLine error={error} />
      <Pressable accessibilityLabel={needsPin ? t('code.pinSubmit') : t('code.submit')} busy={busy} onPress={() => void submit()} testID="code-submit">
        <Text variant="bodyStrong" tone="textOnAccent">
          {needsPin ? t('code.pinSubmit') : t('code.submit')}
        </Text>
      </Pressable>
      <Pressable
        tone="plain"
        accessibilityLabel={t('code.back')}
        onPress={() => {
          auth.cancelSignup();
          onBack();
        }}
        testID="code-back"
      >
        <Text tone="accent">{t('code.back')}</Text>
      </Pressable>
    </AuthScreen>
  );
}
