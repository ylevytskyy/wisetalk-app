import { i18n as authI18n, PhoneStep, useAuthState } from '@wisetalk/features-auth';
import { getDevicesStrings } from '@wisetalk/features-devices';
import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { Redirect, useRouter } from 'expo-router';

export default function PhoneScreen() {
  const router = useRouter();
  const { status } = useAuthState();
  if (status === 'signedIn') return <Redirect href="/home" />;
  const t = getDevicesStrings(authI18n.language);
  return (
    <Stack tone="background" grow>
      <PhoneStep onCodeSent={() => router.push('/code')} />
      <Stack padding="lg" align="center">
        <Pressable testID="open-link-device-button" onPress={() => router.push('/link')}>
          <Text variant="label" tone="accent">
            {t.linkAuthTitle}
          </Text>
        </Pressable>
      </Stack>
    </Stack>
  );
}
