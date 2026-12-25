import { Divider, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';

import { useChatEngine, useChatSnapshot } from '../context';
import { useChatT } from '../i18n';

export interface PrivacySettingsScreenProps {
  onBack?: () => void;
}

/** Per-Account privacy controls for Read Receipts (on/off) and Presence visibility (Contacts / Nobody). */
export function PrivacySettingsScreen({ onBack }: PrivacySettingsScreenProps) {
  const engine = useChatEngine();
  const { privacySettings } = useChatSnapshot();
  const { t } = useChatT();

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  const updateSettings = async (next: typeof privacySettings) => {
    if (saving) return;
    setSaving(true);
    setError(false);
    try {
      await engine.setPrivacySettings(next);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleReadReceipts = () => {
    void updateSettings({
      ...privacySettings,
      readReceipts: !privacySettings.readReceipts,
    });
  };

  const isPresenceContacts = privacySettings.presence === 'contacts';

  const handleTogglePresence = () => {
    void updateSettings({
      ...privacySettings,
      presence: isPresenceContacts ? 'nobody' : 'contacts',
    });
  };

  return (
    <Stack testID="privacy-settings-screen" tone="background" padding="lg" gap="md" grow>
      <Stack direction="row" align="center" gap="sm">
        {onBack !== undefined ? (
          <Pressable testID="settings-back" tone="plain" accessibilityLabel={t('settings.back')} onPress={onBack}>
            <Text variant="label" tone="accent">
              {t('settings.back')}
            </Text>
          </Pressable>
        ) : null}
        <Text variant="title">{t('settings.title')}</Text>
      </Stack>
      <Text tone="textSecondary">{t('settings.subtitle')}</Text>
      <Divider />
      <Stack tone="surface" radius="md" padding="md" gap="sm">
        <Stack direction="row" align="center" justify="space-between" gap="md">
          <Stack grow gap="xxs">
            <Text variant="bodyStrong">{t('settings.readReceiptsTitle')}</Text>
            <Text variant="caption" tone="textSecondary">
              {t('settings.readReceiptsDescription')}
            </Text>
          </Stack>
          <Pressable
            testID="privacy-read-receipts-toggle"
            tone="plain"
            selected={privacySettings.readReceipts}
            disabled={saving}
            accessibilityLabel={t('settings.readReceiptsTitle')}
            onPress={handleToggleReadReceipts}
          >
            <Text variant="label">
              {privacySettings.readReceipts ? t('settings.readReceiptsOn') : t('settings.readReceiptsOff')}
            </Text>
          </Pressable>
        </Stack>
      </Stack>
      <Stack tone="surface" radius="md" padding="md" gap="sm">
        <Stack direction="row" align="center" justify="space-between" gap="md">
          <Stack grow gap="xxs">
            <Text variant="bodyStrong">{t('settings.presenceTitle')}</Text>
            <Text variant="caption" tone="textSecondary">
              {t('settings.presenceDescription')}
            </Text>
          </Stack>
          <Pressable
            testID="privacy-presence-toggle"
            tone="plain"
            selected={isPresenceContacts}
            disabled={saving}
            accessibilityLabel={t('settings.presenceTitle')}
            onPress={handleTogglePresence}
          >
            <Text variant="label">
              {isPresenceContacts ? t('settings.presenceContacts') : t('settings.presenceNobody')}
            </Text>
          </Pressable>
        </Stack>
      </Stack>
      {error ? (
        <Text testID="privacy-settings-error" tone="danger" accessibilityRole="alert">
          {t('settings.saveError')}
        </Text>
      ) : null}
    </Stack>
  );
}
