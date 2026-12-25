import { useAuthState } from '@wisetalk/features-auth';
import { resolvePersonName, useChatSnapshot, useChatT } from '@wisetalk/features-chat';
import { GroupInfoScreen, type SelectableContact } from '@wisetalk/features-groups';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { Platform } from 'react-native';

export default function GroupInfoRoute() {
  const router = useRouter();
  const { accountId } = useAuthState();
  const snapshot = useChatSnapshot();
  const { conversations } = snapshot;
  const { t } = useChatT();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const conversationId = Array.isArray(params.id) ? (params.id[0] ?? '') : (params.id ?? '');

  const conversation = useMemo(
    () => conversations.find((c) => c.conversationId === conversationId) ?? null,
    [conversations, conversationId],
  );

  const availableContacts = useMemo<SelectableContact[]>(() => {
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

  const resolveMemberName = useCallback(
    (memberAccountId: string) =>
      memberAccountId === accountId
        ? t('chat.you')
        : (resolvePersonName(memberAccountId, snapshot) ?? t('chat.peerFallback')),
    [accountId, snapshot, t],
  );

  const handleCopyInviteUrl = useCallback(async (url: string) => {
    if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'navigator' in globalThis) {
      const nav = globalThis.navigator as { clipboard?: { writeText?: (text: string) => Promise<void> } };
      await nav.clipboard?.writeText?.(url).catch(() => undefined);
    }
  }, []);

  return (
    <GroupInfoScreen
      conversation={conversation}
      currentAccountId={accountId ?? ''}
      availableContacts={availableContacts}
      resolveMemberName={resolveMemberName}
      onCopyInviteUrl={handleCopyInviteUrl}
      onBack={() => router.back()}
      onLeft={() => router.replace('/home')}
    />
  );
}
