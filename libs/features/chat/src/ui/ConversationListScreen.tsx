import type { StoredConversation } from '@wisetalk/client-store';
import { ConversationListItem } from '@wisetalk/ui-components';
import { Divider, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';

import { useChatSnapshot } from '../context';
import { useChatT } from '../i18n';
import { resolvePersonName } from '../person-name';
import { formatShortTime } from './format-time';

function isGroupConv(conv: StoredConversation): boolean {
  return conv.kind === 'group';
}

export interface ConversationListScreenProps {
  onOpenConversation: (conversationId: string) => void;
  onOpenContacts: () => void;
  onOpenSettings: () => void;
  /** Optional handler for creating a new E2EE group conversation. */
  onNewGroup?: () => void;
  /** Optional header content injected by the host app (e.g. auth status, notices, language switch). */
  headerSlot?: ReactNode;
}

/** Authenticated home screen: lists 1:1 and group conversations sorted by latest message with navigation to New Group, Contacts, and Privacy Settings. */
export function ConversationListScreen({
  onOpenConversation,
  onOpenContacts,
  onOpenSettings,
  onNewGroup,
  headerSlot,
}: ConversationListScreenProps) {
  const { t } = useChatT();
  const snapshot = useChatSnapshot();
  const { conversations } = snapshot;

  return (
    <Stack testID="conversations-screen" tone="background" padding="lg" gap="md" grow>
      <ScrollView>
        <Stack gap="md">
          {headerSlot}
          <Stack direction="row" align="center" justify="space-between" gap="sm">
            <Text variant="title">{t('conversations.title')}</Text>
            <Stack direction="row" align="center" gap="sm">
              {onNewGroup !== undefined ? (
                <Pressable
                  testID="new-group-button"
                  tone="plain"
                  accessibilityLabel={t('conversations.navNewGroup')}
                  onPress={onNewGroup}
                >
                  <Text variant="label" tone="accent">
                    {t('conversations.navNewGroup')}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                testID="nav-contacts"
                tone="plain"
                accessibilityLabel={t('conversations.navContacts')}
                onPress={onOpenContacts}
              >
                <Text variant="label" tone="accent">
                  {t('conversations.navContacts')}
                </Text>
              </Pressable>
              <Pressable
                testID="nav-settings"
                tone="plain"
                accessibilityLabel={t('conversations.navSettings')}
                onPress={onOpenSettings}
              >
                <Text variant="label" tone="accent">
                  {t('conversations.navSettings')}
                </Text>
              </Pressable>
            </Stack>
          </Stack>
          <Divider />
          {conversations.length === 0 ? (
            <Stack testID="conversations-empty" tone="surface" radius="md" padding="lg" gap="xs">
              <Text variant="bodyStrong">{t('conversations.emptyTitle')}</Text>
              <Text tone="textSecondary">{t('conversations.emptySubtitle')}</Text>
            </Stack>
          ) : (
            <Stack testID="conversations-list" gap="xs">
              {conversations.map((conv) => {
                const isGroup = isGroupConv(conv);
                const groupTitle = conv.group?.title;
                const name = isGroup
                  ? groupTitle && groupTitle.length > 0
                    ? groupTitle
                    : t('conversations.groupFallbackTitle')
                  : (resolvePersonName(conv.peerAccountId, snapshot) ?? t('chat.peerFallback'));
                const memberCountLabel = isGroup
                  ? t('conversations.groupMemberCount', { count: conv.group?.members.length ?? 0 })
                  : undefined;
                const preview = isGroup
                  ? conv.lastMessagePreview !== undefined && conv.lastMessagePreview.length > 0
                    ? `${memberCountLabel} · ${conv.lastMessagePreview}`
                    : (memberCountLabel ?? t('conversations.noMessages'))
                  : (conv.lastMessagePreview ?? t('conversations.noMessages'));

                return (
                  <ConversationListItem
                    key={conv.conversationId}
                    testID={`conversation-item-${conv.conversationId}`}
                    name={name}
                    preview={preview}
                    time={conv.lastMessageAt > 0 ? formatShortTime(conv.lastMessageAt) : ''}
                    unreadCount={conv.unreadCount}
                    onPress={() => onOpenConversation(conv.conversationId)}
                  />
                );
              })}
            </Stack>
          )}
        </Stack>
      </ScrollView>
    </Stack>
  );
}
