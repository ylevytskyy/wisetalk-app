import { Avatar, Divider, PhoneInput, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useState } from 'react';
import { ScrollView } from 'react-native';

import { normalizeUaPhone, type DiscoveredContact } from '../contacts';
import { useChatEngine } from '../context';
import { useChatT } from '../i18n';

export interface ContactsScreenProps {
  onOpenConversation: (conversationId: string) => void;
  onBack?: () => void;
  /** Optional native address-book reader returning raw phone numbers for batch OPRF discovery. */
  readDeviceContacts?: () => Promise<string[]>;
}

type ContactsError = 'invalidPhone' | 'discoverError' | 'deviceContactsUnavailable';

/** Privacy-preserving OPRF contact discovery screen (+380 input on web/native, optional device address-book adapter on native). */
export function ContactsScreen({ onOpenConversation, onBack, readDeviceContacts }: ContactsScreenProps) {
  const engine = useChatEngine();
  const { t } = useChatT();

  const [phone, setPhone] = useState('');
  const [results, setResults] = useState<DiscoveredContact[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startingId, setStartingId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<ContactsError | undefined>(undefined);

  const handleDiscover = async () => {
    const normalized = normalizeUaPhone(phone);
    if (normalized === null) {
      setError('invalidPhone');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const found = await engine.discoverContacts([normalized]);
      setResults(found);
      setSearched(true);
    } catch {
      setError('discoverError');
    } finally {
      setBusy(false);
    }
  };

  const handleImportDeviceContacts = async () => {
    if (readDeviceContacts === undefined) {
      setError('deviceContactsUnavailable');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const rawNumbers = await readDeviceContacts();
      const found = await engine.discoverContacts(rawNumbers);
      setResults(found);
      setSearched(true);
    } catch {
      setError('discoverError');
    } finally {
      setBusy(false);
    }
  };

  const handleStartChat = async (contact: DiscoveredContact) => {
    const peerDeviceId = contact.deviceIds[0];
    if (peerDeviceId === undefined || startingId !== undefined) return;
    setStartingId(contact.accountId);
    setError(undefined);
    try {
      const conv = await engine.startOrGetConversation(contact.accountId, peerDeviceId, contact.phone, contact.deviceIds);
      onOpenConversation(conv.conversationId);
    } catch {
      setError('discoverError');
    } finally {
      setStartingId(undefined);
    }
  };

  return (
    <Stack testID="contacts-screen" tone="background" padding="lg" gap="md" grow>
      <Stack direction="row" align="center" gap="sm">
        {onBack !== undefined ? (
          <Pressable testID="contacts-back" tone="plain" accessibilityLabel={t('contacts.back')} onPress={onBack}>
            <Text variant="label" tone="accent">
              {t('contacts.back')}
            </Text>
          </Pressable>
        ) : null}
        <Text variant="title">{t('contacts.title')}</Text>
      </Stack>
      <Text tone="textSecondary">{t('contacts.subtitle')}</Text>
      <Stack gap="sm">
        <Text variant="label">{t('contacts.phoneLabel')}</Text>
        <PhoneInput
          testID="contacts-phone-input"
          value={phone}
          onChangeText={(next) => {
            setPhone(next);
            if (error !== undefined) setError(undefined);
          }}
          accessibilityLabel={t('contacts.phoneLabel')}
          placeholder={t('contacts.phonePlaceholder')}
        />
        <Pressable
          testID="contacts-discover-btn"
          busy={busy}
          disabled={busy}
          accessibilityLabel={t('contacts.discoverButton')}
          onPress={() => void handleDiscover()}
        >
          <Text variant="bodyStrong" tone="textOnAccent">
            {busy ? t('contacts.discoveringButton') : t('contacts.discoverButton')}
          </Text>
        </Pressable>
        {readDeviceContacts !== undefined ? (
          <Pressable
            testID="contacts-import-btn"
            tone="plain"
            busy={busy}
            disabled={busy}
            accessibilityLabel={t('contacts.importDeviceButton')}
            onPress={() => void handleImportDeviceContacts()}
          >
            <Text variant="label" tone="accent">
              {t('contacts.importDeviceButton')}
            </Text>
          </Pressable>
        ) : null}
      </Stack>
      {error !== undefined ? (
        <Text testID="contacts-error" tone="danger" accessibilityRole="alert">
          {t(`contacts.${error}`)}
        </Text>
      ) : null}
      <Divider />
      <ScrollView>
        <Stack testID="contacts-results" gap="sm">
          {searched && results.length === 0 ? (
            <Text testID="contacts-empty" tone="textSecondary">
              {t('contacts.emptyResult')}
            </Text>
          ) : (
            results.map((contact) => (
              <Stack
                key={contact.accountId}
                testID={`contact-row-${contact.accountId}`}
                direction="row"
                align="center"
                justify="space-between"
                gap="md"
                padding="md"
                tone="surface"
                radius="md"
              >
                <Stack direction="row" align="center" gap="sm" grow>
                  <Avatar name={contact.phone} size="sm" decorative />
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {contact.phone}
                  </Text>
                </Stack>
                <Pressable
                  testID={`contact-start-chat-${contact.accountId}`}
                  busy={startingId === contact.accountId}
                  disabled={startingId !== undefined || contact.deviceIds.length === 0}
                  accessibilityLabel={t('contacts.startChat')}
                  onPress={() => void handleStartChat(contact)}
                >
                  <Text variant="label" tone="textOnAccent">
                    {t('contacts.startChat')}
                  </Text>
                </Pressable>
              </Stack>
            ))
          )}
        </Stack>
      </ScrollView>
    </Stack>
  );
}
