import { ChatScreen } from '@wisetalk/features-chat';
import { useLocalSearchParams, useRouter } from 'expo-router';

export default function ChatRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const conversationId = Array.isArray(params.id) ? (params.id[0] ?? '') : (params.id ?? '');
  return (
    <ChatScreen
      conversationId={conversationId}
      onBack={() => router.back()}
      onOpenGroupInfo={(id) => router.push({ pathname: '/groups/[id]/info', params: { id } })}
    />
  );
}
