import { Stack, Text } from '@wisetalk/ui-primitives';

import { useAuthState } from '../context';
import { useT } from '../i18n';
import { AuthScreen } from './Layout';
import { LanguageSwitch } from './LanguageSwitch';
import { NoticeBanner } from './NoticeBanner';
import { PinReminder } from './PinReminder';

/** The signed-in route: confirms the registered Device and carries the PIN reminder. */
export function SignedInHome() {
  const { t } = useT();
  const { deviceId } = useAuthState();
  return (
    <AuthScreen testID="home-screen">
      <LanguageSwitch />
      <Stack gap="sm">
        <Text variant="title">{t('home.title')}</Text>
        <Text tone="textSecondary">{t('home.subtitle')}</Text>
        {deviceId === undefined ? null : <Text variant="caption" tone="textMuted" testID="home-device">{t('home.device', { id: deviceId })}</Text>}
      </Stack>
      <NoticeBanner />
      <PinReminder />
    </AuthScreen>
  );
}
