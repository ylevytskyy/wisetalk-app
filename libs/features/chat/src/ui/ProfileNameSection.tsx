import { Input, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useEffect, useState } from 'react';

import { useChatEngine } from '../context';
import { useChatT } from '../i18n';
import { normalizeProfileName } from '../receipts';

/** Settings section where the user picks the name other people see. Clearing the field removes it. */
export function ProfileNameSection() {
  const engine = useChatEngine();
  const { t } = useChatT();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [failed, setFailed] = useState(false);

  const resetFeedback = () => {
    setSaved(false);
    setInvalid(false);
    setFailed(false);
  };

  useEffect(() => {
    let active = true;
    void engine
      .getProfileName()
      .then((current) => {
        if (active && current !== null) setName(current);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [engine]);

  const handleSave = async () => {
    if (saving) return;
    const trimmed = name.trim();
    resetFeedback();
    if (trimmed.length > 0 && normalizeProfileName(trimmed) === null) {
      setInvalid(true);
      return;
    }
    setSaving(true);
    try {
      await engine.setProfileName(trimmed.length > 0 ? trimmed : null);
      setSaved(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack testID="profile-name-section" tone="surface" radius="md" padding="md" gap="sm">
      <Text variant="bodyStrong">{t('profile.title')}</Text>
      <Text variant="caption" tone="textSecondary">
        {t('profile.description')}
      </Text>
      <Input
        testID="profile-name-input"
        value={name}
        onChangeText={(next) => {
          setName(next);
          resetFeedback();
        }}
        accessibilityLabel={t('profile.title')}
        placeholder={t('profile.placeholder')}
        autoComplete="name"
        returnKeyType="done"
        onSubmitEditing={() => void handleSave()}
      />
      <Pressable
        testID="profile-name-save"
        busy={saving}
        disabled={saving}
        accessibilityLabel={t('profile.save')}
        onPress={() => void handleSave()}
      >
        <Text variant="label" tone="textOnAccent">
          {t('profile.save')}
        </Text>
      </Pressable>
      {saved ? (
        <Text testID="profile-name-saved" variant="caption" tone="success">
          {t('profile.saved')}
        </Text>
      ) : null}
      {invalid ? (
        <Text testID="profile-name-error" tone="danger" accessibilityRole="alert">
          {t('profile.invalid')}
        </Text>
      ) : null}
      {failed ? (
        <Text testID="profile-name-error" tone="danger" accessibilityRole="alert">
          {t('profile.saveError')}
        </Text>
      ) : null}
    </Stack>
  );
}
