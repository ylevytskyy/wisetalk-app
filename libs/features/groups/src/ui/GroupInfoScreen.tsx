import { GroupsApiError } from '@wisetalk/client-api';
import type { GroupRole, StoredConversation } from '@wisetalk/client-store';
import { Avatar, Badge, Divider, Input, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';
import { ScrollView } from 'react-native';

import { useGroupsEngine } from '../context';
import type { GroupAvatarInput, GroupInviteLinkResult } from '../engine';
import { useGroupsT, type GroupsTranslationKey } from '../i18n';
import type { SelectableContact } from './CreateGroupScreen';

export interface GroupInfoScreenProps {
  conversation: StoredConversation | null;
  currentAccountId: string;
  availableContacts?: readonly SelectableContact[];
  resolveMemberName?: (accountId: string) => string;
  onPickAvatar?: () => Promise<GroupAvatarInput | null>;
  onCopyInviteUrl?: (url: string) => Promise<void> | void;
  onLeft?: (conversationId: string) => void;
  onBack?: () => void;
}

function isAdminRole(role: GroupRole): boolean {
  return role === 'ADMIN';
}

function mapActionError(err: unknown): GroupsTranslationKey {
  if (err instanceof GroupsApiError && err.code === 'ADMIN_REQUIRED') {
    return 'info.errorAdminRequired';
  }
  return 'info.errorActionFailed';
}

/** Group Info screen: decrypted metadata, members + Admin badges, Admin-only management controls, invite link, and Leave Group. */
export function GroupInfoScreen({
  conversation,
  currentAccountId,
  availableContacts = [],
  resolveMemberName,
  onPickAvatar,
  onCopyInviteUrl,
  onLeft,
  onBack,
}: GroupInfoScreenProps) {
  const engine = useGroupsEngine();
  const { t } = useGroupsT();

  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<GroupsTranslationKey | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editAvatar, setEditAvatar] = useState<GroupAvatarInput | null | undefined>(undefined);
  const [addingMembers, setAddingMembers] = useState(false);
  const [selectedAddIds, setSelectedAddIds] = useState<string[]>([]);
  const [inviteResult, setInviteResult] = useState<GroupInviteLinkResult | null>(null);
  const [copied, setCopied] = useState(false);

  const group = conversation?.group;
  if (conversation === null || group === undefined) {
    return (
      <Stack testID="group-info-screen" tone="background" padding="lg" gap="md" grow>
        {onBack !== undefined ? (
          <Pressable testID="group-info-back" tone="plain" accessibilityLabel={t('common.back')} onPress={onBack}>
            <Text variant="label" tone="accent">
              {t('common.back')}
            </Text>
          </Pressable>
        ) : null}
        <Text testID="group-info-not-found" tone="textSecondary">
          {t('info.notFound')}
        </Text>
      </Stack>
    );
  }

  const conversationId = conversation.conversationId;
  const isAdmin = group.myRole === 'ADMIN' && !group.removed;
  const memberIds = new Set(group.members.map((m) => m.accountId));
  const addCandidates = availableContacts.filter((c) => !memberIds.has(c.accountId));
  const activeInviteId = inviteResult?.inviteId ?? group.activeInviteId;

  const displayNameFor = (accountId: string) => resolveMemberName?.(accountId) ?? accountId;

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setErrorKey(null);
    try {
      await fn();
    } catch (err) {
      setErrorKey(mapActionError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenEdit = () => {
    setEditTitle(group.title);
    setEditDescription(group.description ?? '');
    setEditAvatar(undefined);
    setEditing((prev) => !prev);
  };

  const handlePickEditAvatar = async () => {
    if (onPickAvatar === undefined) return;
    try {
      const picked = await onPickAvatar();
      if (picked !== null) setEditAvatar(picked);
    } catch {
      // Ignore canceled picker.
    }
  };

  const handleSaveMetadata = () =>
    runAction(async () => {
      await engine.updateMetadata(conversationId, {
        title: editTitle.trim() || group.title,
        description: editDescription.trim(),
        ...(editAvatar !== undefined ? { avatar: editAvatar } : {}),
      });
      setEditing(false);
    });

  const handleAddSelectedMembers = () =>
    runAction(async () => {
      const picked = addCandidates
        .filter((c) => selectedAddIds.includes(c.accountId))
        .map((c) => ({ accountId: c.accountId, deviceIds: [...c.deviceIds] }));
      if (picked.length === 0) return;
      await engine.addMembers(conversationId, picked);
      setSelectedAddIds([]);
      setAddingMembers(false);
    });

  const handleCreateInvite = () =>
    runAction(async () => {
      const res = await engine.createInviteLink(conversationId);
      setInviteResult(res);
      setCopied(false);
    });

  const handleCopyInvite = async () => {
    if (inviteResult === null) return;
    await onCopyInviteUrl?.(inviteResult.inviteUrl);
    setCopied(true);
  };

  const handleRevokeInvite = () =>
    runAction(async () => {
      if (activeInviteId === undefined) return;
      await engine.revokeInviteLink(conversationId, activeInviteId);
      setInviteResult(null);
      setCopied(false);
    });

  const handleLeave = () =>
    runAction(async () => {
      await engine.leaveGroup(conversationId);
      onLeft?.(conversationId);
    });

  return (
    <Stack testID="group-info-screen" tone="background" padding="lg" gap="md" grow>
      <ScrollView>
        <Stack gap="md">
          <Stack direction="row" align="center" gap="sm">
            {onBack !== undefined ? (
              <Pressable testID="group-info-back" tone="plain" accessibilityLabel={t('common.back')} onPress={onBack}>
                <Text variant="label" tone="accent">
                  {t('common.back')}
                </Text>
              </Pressable>
            ) : null}
            <Text variant="title">{t('info.title')}</Text>
          </Stack>
          <Divider />

          <Stack direction="row" align="center" gap="md">
            <Avatar name={group.title} size="lg" />
            <Stack grow gap="xxs">
              <Text testID="group-info-title" variant="title">
                {group.title}
              </Text>
              {group.description !== undefined && group.description.length > 0 ? (
                <Text testID="group-info-description" tone="textSecondary">
                  {group.description}
                </Text>
              ) : null}
              <Text testID="group-info-member-count" variant="caption" tone="textMuted">
                {t('info.memberCount', { count: group.members.length })}
              </Text>
            </Stack>
          </Stack>

          {group.removed ? (
            <Stack testID="group-info-removed-banner" tone="surfaceRaised" radius="md" padding="md">
              <Text tone="textSecondary">{t('info.removedBanner')}</Text>
            </Stack>
          ) : null}

          {errorKey !== null ? (
            <Text testID="group-info-error" tone="danger" accessibilityRole="alert">
              {t(errorKey)}
            </Text>
          ) : null}

          {isAdmin ? (
            <Stack gap="sm">
              <Pressable
                testID="group-info-edit-toggle"
                tone="plain"
                disabled={busy}
                accessibilityLabel={t('info.editButton')}
                onPress={handleOpenEdit}
              >
                <Text variant="label" tone="accent">
                  {t('info.editButton')}
                </Text>
              </Pressable>
              {editing ? (
                <Stack testID="group-info-edit-form" tone="surface" radius="md" padding="md" gap="sm">
                  <Input
                    testID="group-info-edit-title-input"
                    value={editTitle}
                    onChangeText={setEditTitle}
                    accessibilityLabel={t('info.editTitleLabel')}
                    disabled={busy}
                  />
                  <Input
                    testID="group-info-edit-description-input"
                    value={editDescription}
                    onChangeText={setEditDescription}
                    accessibilityLabel={t('info.editDescriptionLabel')}
                    disabled={busy}
                  />
                  {onPickAvatar !== undefined ? (
                    <Stack direction="row" gap="sm">
                      <Pressable
                        testID="group-info-edit-avatar-pick"
                        tone="plain"
                        disabled={busy}
                        accessibilityLabel={t('info.editAvatarButton')}
                        onPress={() => void handlePickEditAvatar()}
                      >
                        <Text variant="label" tone="accent">
                          {t('info.editAvatarButton')}
                        </Text>
                      </Pressable>
                      <Pressable
                        testID="group-info-edit-avatar-clear"
                        tone="plain"
                        disabled={busy}
                        accessibilityLabel={t('info.clearAvatarButton')}
                        onPress={() => setEditAvatar(null)}
                      >
                        <Text variant="label" tone="danger">
                          {t('info.clearAvatarButton')}
                        </Text>
                      </Pressable>
                    </Stack>
                  ) : null}
                  <Pressable
                    testID="group-info-edit-save"
                    tone="accent"
                    disabled={busy}
                    accessibilityLabel={t('info.saveMetadataButton')}
                    onPress={() => void handleSaveMetadata()}
                  >
                    <Text variant="label" tone="textOnAccent">
                      {t('info.saveMetadataButton')}
                    </Text>
                  </Pressable>
                </Stack>
              ) : null}
            </Stack>
          ) : null}

          <Divider />

          <Stack gap="sm">
            <Stack direction="row" align="center" justify="space-between">
              <Text variant="bodyStrong">{t('info.membersSection')}</Text>
              {isAdmin ? (
                <Pressable
                  testID="group-info-add-member-toggle"
                  tone="plain"
                  disabled={busy}
                  accessibilityLabel={t('info.addMemberButton')}
                  onPress={() => setAddingMembers((prev) => !prev)}
                >
                  <Text variant="label" tone="accent">
                    {t('info.addMemberButton')}
                  </Text>
                </Pressable>
              ) : null}
            </Stack>

            {isAdmin && addingMembers ? (
              <Stack testID="group-info-add-panel" tone="surface" radius="md" padding="md" gap="sm">
                {addCandidates.length === 0 ? (
                  <Text tone="textSecondary">{t('info.addMemberEmpty')}</Text>
                ) : (
                  <>
                    {addCandidates.map((contact) => {
                      const selected = selectedAddIds.includes(contact.accountId);
                      return (
                        <Pressable
                          key={contact.accountId}
                          testID={`group-info-add-candidate-${contact.accountId}`}
                          tone="plain"
                          stretch
                          selected={selected}
                          disabled={busy}
                          accessibilityLabel={contact.displayName}
                          onPress={() =>
                            setSelectedAddIds((prev) =>
                              prev.includes(contact.accountId)
                                ? prev.filter((id) => id !== contact.accountId)
                                : [...prev, contact.accountId],
                            )
                          }
                        >
                          <Stack direction="row" align="center" gap="sm" padding="xs">
                            <Avatar name={contact.displayName} size="sm" decorative />
                            <Text>{contact.displayName}</Text>
                          </Stack>
                        </Pressable>
                      );
                    })}
                    <Pressable
                      testID="group-info-add-member-submit"
                      tone="accent"
                      disabled={busy || selectedAddIds.length === 0}
                      accessibilityLabel={t('info.addMemberSubmit')}
                      onPress={() => void handleAddSelectedMembers()}
                    >
                      <Text variant="label" tone="textOnAccent">
                        {t('info.addMemberSubmit')}
                      </Text>
                    </Pressable>
                  </>
                )}
              </Stack>
            ) : null}

            <Stack testID="group-info-members" gap="xs">
              {group.members.map((member) => {
                const name = displayNameFor(member.accountId);
                const isSelf = member.accountId === currentAccountId;
                const isMemberAdmin = isAdminRole(member.role);
                return (
                  <Stack
                    key={member.accountId}
                    testID={`group-info-member-${member.accountId}`}
                    direction="row"
                    align="center"
                    justify="space-between"
                    tone="surface"
                    radius="md"
                    padding="sm"
                    gap="sm"
                  >
                    <Stack direction="row" align="center" gap="sm" grow>
                      <Avatar name={name} size="sm" decorative />
                      <Text variant="bodyStrong" numberOfLines={1}>
                        {name}
                      </Text>
                      {isMemberAdmin ? (
                        <Badge testID={`group-info-admin-badge-${member.accountId}`} label={t('common.roleAdmin')} />
                      ) : null}
                    </Stack>
                    {isAdmin && !isSelf ? (
                      <Stack direction="row" align="center" gap="xs">
                        {isMemberAdmin ? (
                          <Pressable
                            testID={`group-info-demote-${member.accountId}`}
                            tone="plain"
                            disabled={busy}
                            accessibilityLabel={t('info.demoteButton')}
                            onPress={() =>
                              void runAction(async () => {
                                await engine.setMemberRole(conversationId, member.accountId, 'MEMBER');
                              })
                            }
                          >
                            <Text variant="caption" tone="accent">
                              {t('info.demoteButton')}
                            </Text>
                          </Pressable>
                        ) : (
                          <Pressable
                            testID={`group-info-promote-${member.accountId}`}
                            tone="plain"
                            disabled={busy}
                            accessibilityLabel={t('info.promoteButton')}
                            onPress={() =>
                              void runAction(async () => {
                                await engine.setMemberRole(conversationId, member.accountId, 'ADMIN');
                              })
                            }
                          >
                            <Text variant="caption" tone="accent">
                              {t('info.promoteButton')}
                            </Text>
                          </Pressable>
                        )}
                        <Pressable
                          testID={`group-info-remove-${member.accountId}`}
                          tone="plain"
                          disabled={busy}
                          accessibilityLabel={t('info.removeMemberButton')}
                          onPress={() =>
                            void runAction(async () => {
                              await engine.removeMember(conversationId, member.accountId);
                            })
                          }
                        >
                          <Text variant="caption" tone="danger">
                            {t('info.removeMemberButton')}
                          </Text>
                        </Pressable>
                      </Stack>
                    ) : null}
                  </Stack>
                );
              })}
            </Stack>
          </Stack>

          {isAdmin ? (
            <>
              <Divider />
              <Stack testID="group-info-invite-section" gap="sm">
                <Text variant="bodyStrong">{t('info.inviteSection')}</Text>
                <Pressable
                  testID="group-info-invite-create"
                  tone="accent"
                  disabled={busy}
                  accessibilityLabel={t('info.createInviteButton')}
                  onPress={() => void handleCreateInvite()}
                >
                  <Text variant="label" tone="textOnAccent">
                    {t('info.createInviteButton')}
                  </Text>
                </Pressable>
                {inviteResult !== null ? (
                  <Stack tone="surface" radius="md" padding="sm" gap="xs">
                    <Text testID="group-info-invite-url" variant="caption" tone="textSecondary">
                      {inviteResult.inviteUrl}
                    </Text>
                    <Stack direction="row" gap="sm">
                      <Pressable
                        testID="group-info-invite-copy"
                        tone="plain"
                        accessibilityLabel={t('info.copyInviteButton')}
                        onPress={() => void handleCopyInvite()}
                      >
                        <Text variant="label" tone="accent">
                          {copied ? t('info.copiedInvite') : t('info.copyInviteButton')}
                        </Text>
                      </Pressable>
                      <Pressable
                        testID="group-info-invite-revoke"
                        tone="plain"
                        disabled={busy}
                        accessibilityLabel={t('info.revokeInviteButton')}
                        onPress={() => void handleRevokeInvite()}
                      >
                        <Text variant="label" tone="danger">
                          {t('info.revokeInviteButton')}
                        </Text>
                      </Pressable>
                    </Stack>
                  </Stack>
                ) : activeInviteId !== undefined ? (
                  <Pressable
                    testID="group-info-invite-revoke"
                    tone="plain"
                    disabled={busy}
                    accessibilityLabel={t('info.revokeInviteButton')}
                    onPress={() => void handleRevokeInvite()}
                  >
                    <Text variant="label" tone="danger">
                      {t('info.revokeInviteButton')}
                    </Text>
                  </Pressable>
                ) : null}
              </Stack>
            </>
          ) : null}

          {!group.removed ? (
            <>
              <Divider />
              <Pressable
                testID="group-info-leave"
                tone="danger"
                busy={busy}
                disabled={busy}
                accessibilityLabel={t('info.leaveButton')}
                onPress={() => void handleLeave()}
              >
                <Text variant="label" tone="textOnAccent">
                  {busy ? t('info.leavingButton') : t('info.leaveButton')}
                </Text>
              </Pressable>
            </>
          ) : null}
        </Stack>
      </ScrollView>
    </Stack>
  );
}
