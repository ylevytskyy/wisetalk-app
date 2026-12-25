import { GroupsApiError } from '@wisetalk/client-api';
import type { StoredConversation } from '@wisetalk/client-store';
import { Avatar, Divider, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useEffect, useState } from 'react';

import { useGroupsEngine } from '../context';
import type { GroupInvitePreview } from '../engine';
import { useGroupsT, type GroupsTranslationKey } from '../i18n';
import { parseInviteUrl } from '../invite-url';

export interface JoinInviteScreenProps {
  inviteUrl: string;
  onJoined: (conversation: StoredConversation) => void;
  onOpenExisting?: (conversationId: string) => void;
  onBack?: () => void;
}

function mapInviteError(err: unknown): GroupsTranslationKey {
  if (err instanceof GroupsApiError) {
    if (err.code === 'INVITE_REVOKED' || err.code === 'INVITE_NOT_FOUND' || err.code === 'GROUP_NOT_FOUND') {
      return 'invite.errorRevoked';
    }
    if (err.code === 'INVITE_EXPIRED' || err.code === 'INVITE_EXHAUSTED') {
      return 'invite.errorExpired';
    }
  }
  return 'invite.errorJoinFailed';
}

/** Invite-link join screen: parses token + `#metaKey`, decrypts E2EE group preview locally, and joins via External Commit. */
export function JoinInviteScreen({ inviteUrl, onJoined, onOpenExisting, onBack }: JoinInviteScreenProps) {
  const engine = useGroupsEngine();
  const { t } = useGroupsT();

  const [preview, setPreview] = useState<GroupInvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [errorKey, setErrorKey] = useState<GroupsTranslationKey | null>(null);

  useEffect(() => {
    let active = true;
    const parsed = parseInviteUrl(inviteUrl);
    if (parsed === null) {
      setPreview(null);
      setErrorKey('invite.errorInvalidLink');
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorKey(null);
    void engine
      .previewInviteLink(inviteUrl)
      .then((res) => {
        if (!active) return;
        setPreview(res);
      })
      .catch((err) => {
        if (!active) return;
        setPreview(null);
        setErrorKey(mapInviteError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [engine, inviteUrl]);

  const handleJoin = async () => {
    if (joining) return;
    setJoining(true);
    setErrorKey(null);
    try {
      const conv = await engine.joinByInviteLink(inviteUrl);
      onJoined(conv);
    } catch (err) {
      setErrorKey(mapInviteError(err));
    } finally {
      setJoining(false);
    }
  };

  return (
    <Stack testID="join-invite-screen" tone="background" padding="lg" gap="md" grow>
      <Stack direction="row" align="center" gap="sm">
        {onBack !== undefined ? (
          <Pressable testID="join-invite-back" tone="plain" accessibilityLabel={t('common.back')} onPress={onBack}>
            <Text variant="label" tone="accent">
              {t('common.back')}
            </Text>
          </Pressable>
        ) : null}
        <Text variant="title">{t('invite.title')}</Text>
      </Stack>
      <Divider />

      {loading ? (
        <Text testID="join-invite-loading" tone="textSecondary">
          {t('invite.loadingPreview')}
        </Text>
      ) : null}

      {errorKey !== null ? (
        <Stack testID="join-invite-error-box" tone="surface" radius="md" padding="md">
          <Text testID="join-invite-error" tone="danger" accessibilityRole="alert">
            {t(errorKey)}
          </Text>
        </Stack>
      ) : null}

      {preview !== null ? (
        <Stack testID="join-invite-preview" tone="surface" radius="md" padding="lg" gap="md" align="center">
          <Avatar name={preview.title} size="lg" />
          <Text testID="join-invite-title" variant="title">
            {preview.title}
          </Text>
          {preview.description !== undefined && preview.description.length > 0 ? (
            <Text testID="join-invite-description" tone="textSecondary">
              {preview.description}
            </Text>
          ) : null}
          <Text testID="join-invite-member-count" variant="caption" tone="textMuted">
            {t('invite.memberCount', { count: preview.memberCount })}
          </Text>

          {preview.alreadyMember ? (
            <Stack gap="sm" align="center">
              <Text tone="textSecondary">{t('invite.alreadyMember')}</Text>
              {onOpenExisting !== undefined ? (
                <Pressable
                  testID="join-invite-open"
                  tone="accent"
                  accessibilityLabel={t('invite.openGroupButton')}
                  onPress={() => onOpenExisting(preview.conversationId)}
                >
                  <Text variant="label" tone="textOnAccent">
                    {t('invite.openGroupButton')}
                  </Text>
                </Pressable>
              ) : null}
            </Stack>
          ) : (
            <Pressable
              testID="join-invite-submit"
              tone="accent"
              busy={joining}
              disabled={joining}
              accessibilityLabel={t('invite.joinButton')}
              onPress={() => void handleJoin()}
            >
              <Text variant="label" tone="textOnAccent">
                {joining ? t('invite.joiningButton') : t('invite.joinButton')}
              </Text>
            </Pressable>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
}
