import { resolvePersonName, useChatSnapshot, useChatT } from '@wisetalk/features-chat';
import { CreateGroupScreen, type SelectableContact } from '@wisetalk/features-groups';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';

export default function NewGroupRoute() {
  const router = useRouter();
  const snapshot = useChatSnapshot();
  const { conversations } = snapshot;
  const { t } = useChatT();

  const contacts = useMemo<SelectableContact[]>(() => {
    const byAccount = new Map<string, SelectableContact>();
    for (const conv of conversations) {
      if (conv.kind === 'group' || !conv.peerAccountId || !conv.peerDeviceId) continue;
      if (!byAccount.has(conv.peerAccountId)) {
        byAccount.set(conv.peerAccountId, {
          accountId: conv.peerAccountId,
          deviceIds: conv.peerDeviceIds && conv.peerDeviceIds.length > 0 ? conv.peerDeviceIds : [conv.peerDeviceId],
          displayName: resolvePersonName(conv.peerAccountId, snapshot) ?? t('chat.peerFallback'),
        });
      }
    }
    return [...byAccount.values()];
  }, [conversations, snapshot, t]);

  return (
    <CreateGroupScreen
      contacts={contacts}
      onBack={() => router.back()}
      onCreated={(conv) => router.replace({ pathname: '/chat/[id]', params: { id: conv.conversationId } })}
    />
  );
}
