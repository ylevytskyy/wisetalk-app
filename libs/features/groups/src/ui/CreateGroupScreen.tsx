import type { StoredConversation } from '@wisetalk/client-store';
import { Avatar, Divider, Input, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';
import { ScrollView } from 'react-native';

import { useGroupsEngine } from '../context';
import type { GroupAvatarInput } from '../engine';
import { useGroupsT, type GroupsTranslationKey } from '../i18n';

export interface SelectableContact {
  accountId: string;
  deviceIds: string[];
  displayName: string;
}

export interface CreateGroupScreenProps {
  contacts: readonly SelectableContact[];
  onCreated: (conversation: StoredConversation) => void;
  onBack?: () => void;
  onPickAvatar?: () => Promise<GroupAvatarInput | null>;
}

/** Group creation screen: title, optional description & avatar picker, and multi-select contact list. */
export function CreateGroupScreen({ contacts, onCreated, onBack, onPickAvatar }: CreateGroupScreenProps) {
  const engine = useGroupsEngine();
  const { t } = useGroupsT();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [avatar, setAvatar] = useState<GroupAvatarInput | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorKey, setErrorKey] = useState<GroupsTranslationKey | null>(null);

  const toggleContact = (accountId: string) => {
    setSelectedIds((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId],
    );
  };

  const handlePickAvatar = async () => {
    if (onPickAvatar === undefined) return;
    try {
      const picked = await onPickAvatar();
      if (picked !== null) setAvatar(picked);
    } catch {
      // Ignore canceled picker.
    }
  };

  const handleSubmit = async () => {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0) {
      setErrorKey('create.errorTitleRequired');
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setErrorKey(null);
    try {
      const selectedMembers = contacts
        .filter((c) => selectedIds.includes(c.accountId))
        .map((c) => ({ accountId: c.accountId, deviceIds: [...c.deviceIds] }));
      const trimmedDescription = description.trim();
      const created = await engine.createGroup({
        title: trimmedTitle,
        ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
        ...(avatar !== null ? { avatar } : {}),
        members: selectedMembers,
      });
      onCreated(created);
    } catch {
      setErrorKey('create.errorCreateFailed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Stack testID="create-group-screen" tone="background" padding="lg" gap="md" grow>
      <ScrollView>
        <Stack gap="md">
          <Stack direction="row" align="center" gap="sm">
            {onBack !== undefined ? (
              <Pressable testID="create-group-back" tone="plain" accessibilityLabel={t('common.back')} onPress={onBack}>
                <Text variant="label" tone="accent">
                  {t('common.back')}
                </Text>
              </Pressable>
            ) : null}
            <Text variant="title">{t('create.title')}</Text>
          </Stack>
          <Divider />
          <Stack gap="sm">
            <Text variant="label">{t('create.groupTitleLabel')}</Text>
            <Input
              testID="create-group-title-input"
              value={title}
              onChangeText={(next) => {
                setTitle(next);
                if (errorKey !== null) setErrorKey(null);
              }}
              placeholder={t('create.groupTitlePlaceholder')}
              accessibilityLabel={t('create.groupTitleLabel')}
              disabled={submitting}
            />
            <Text variant="label">{t('create.descriptionLabel')}</Text>
            <Input
              testID="create-group-description-input"
              value={description}
              onChangeText={setDescription}
              placeholder={t('create.descriptionPlaceholder')}
              accessibilityLabel={t('create.descriptionLabel')}
              disabled={submitting}
            />
            {onPickAvatar !== undefined ? (
              <Stack direction="row" align="center" gap="sm">
                <Pressable
                  testID="create-group-avatar-pick"
                  tone="plain"
                  disabled={submitting}
                  accessibilityLabel={t('create.pickAvatar')}
                  onPress={() => void handlePickAvatar()}
                >
                  <Text variant="label" tone="accent">
                    {t('create.pickAvatar')}
                  </Text>
                </Pressable>
                {avatar !== null ? (
                  <>
                    <Text testID="create-group-avatar-selected" variant="caption" tone="textSecondary">
                      {t('create.avatarSelected')}
                    </Text>
                    <Pressable
                      testID="create-group-avatar-clear"
                      tone="plain"
                      disabled={submitting}
                      accessibilityLabel={t('create.clearAvatar')}
                      onPress={() => setAvatar(null)}
                    >
                      <Text variant="label" tone="danger">
                        {t('create.clearAvatar')}
                      </Text>
                    </Pressable>
                  </>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
          <Divider />
          <Stack gap="sm">
            <Text variant="bodyStrong">{t('create.membersTitle')}</Text>
            {contacts.length === 0 ? (
              <Text testID="create-group-members-empty" tone="textSecondary">
                {t('create.membersEmpty')}
              </Text>
            ) : (
              <Stack testID="create-group-contacts-list" gap="xs">
                {contacts.map((contact) => {
                  const selected = selectedIds.includes(contact.accountId);
                  return (
                    <Pressable
                      key={contact.accountId}
                      testID={`create-group-contact-${contact.accountId}`}
                      tone="plain"
                      stretch
                      selected={selected}
                      disabled={submitting}
                      accessibilityLabel={contact.displayName}
                      onPress={() => toggleContact(contact.accountId)}
                    >
                      <Stack direction="row" align="center" gap="sm" padding="sm">
                        <Avatar name={contact.displayName} size="sm" decorative />
                        <Text variant="bodyStrong">{contact.displayName}</Text>
                      </Stack>
                    </Pressable>
                  );
                })}
              </Stack>
            )}
          </Stack>
          {errorKey !== null ? (
            <Text testID="create-group-error" tone="danger" accessibilityRole="alert">
              {t(errorKey)}
            </Text>
          ) : null}
          <Pressable
            testID="create-group-submit"
            tone="accent"
            busy={submitting}
            disabled={submitting}
            accessibilityLabel={t('create.submitButton')}
            onPress={() => void handleSubmit()}
          >
            <Text variant="label" tone="textOnAccent">
              {submitting ? t('create.submittingButton') : t('create.submitButton')}
            </Text>
          </Pressable>
        </Stack>
      </ScrollView>
    </Stack>
  );
}
