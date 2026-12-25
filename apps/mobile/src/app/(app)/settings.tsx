import { i18n as authI18n } from '@wisetalk/features-auth';
import { PrivacySettingsScreen, ProfileNameSection } from '@wisetalk/features-chat';
import { getDevicesStrings } from '@wisetalk/features-devices';
import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useRouter } from 'expo-router';
import { ScrollView } from 'react-native';

export default function SettingsRoute() {
  const router = useRouter();
  const t = getDevicesStrings(authI18n.language);
  return (
    // Scrolls, so the sections below Privacy stay reachable on short screens and with the keyboard open.
    <Stack tone="background" grow>
      <ScrollView testID="settings-scroll" keyboardShouldPersistTaps="handled">
      <PrivacySettingsScreen onBack={() => router.back()} />
      <Stack padding="lg" gap="md">
        <ProfileNameSection />
        <Box tone="surfaceRaised" radius="md" padding="md">
          <Pressable testID="open-linked-devices-button" onPress={() => router.push('/devices')}>
            <Text variant="label" tone="accent">
              {t.title}
            </Text>
          </Pressable>
        </Box>
      </Stack>
      </ScrollView>
    </Stack>
  );
}
