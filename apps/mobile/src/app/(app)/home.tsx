import { i18n as authI18n, SignedInHome } from '@wisetalk/features-auth';
import { ConversationListScreen } from '@wisetalk/features-chat';
import { getDevicesStrings } from '@wisetalk/features-devices';
import { Stack, Text } from '@wisetalk/ui-primitives';
import { useRouter } from 'expo-router';
import { useWindowDimensions } from 'react-native';

const SPLIT_PANE_BREAKPOINT = 768;

export default function HomeScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();

  // On wide viewports (>= 768px), `(app)/_layout.tsx` renders ConversationListScreen in the persistent left rail.
  if (width >= SPLIT_PANE_BREAKPOINT) {
    const t = getDevicesStrings(authI18n.language);
    return (
      <Stack testID="split-pane-empty" tone="background" align="center" justify="center" padding="lg" grow>
        <Text variant="body" tone="textMuted">
          {t.selectConversationPrompt}
        </Text>
      </Stack>
    );
  }

  return (
    <ConversationListScreen
      headerSlot={<SignedInHome />}
      onOpenConversation={(id) => router.push({ pathname: '/chat/[id]', params: { id } })}
      onOpenContacts={() => router.push('/contacts')}
      onOpenSettings={() => router.push('/settings')}
      onNewGroup={() => router.push('/groups/new')}
    />
  );
}
