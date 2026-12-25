import { useEffect, useState } from 'react';
import { DevicesApiError } from '@wisetalk/client-api';
import { DeviceListItem } from '@wisetalk/ui-components';
import { Box, Input, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useDevicesEngine, useDevicesSnapshot } from '../context';
import { getDevicesStrings, type DevicesI18nKey } from '../i18n';

export interface LinkedDevicesScreenProps {
  language?: string;
  onBack: () => void;
}

function mapDeviceError(err: unknown, t: Record<DevicesI18nKey, string>): string {
  if (err instanceof Error && err.message === 'INVALID_LINK_URI') return t.errorInvalidUri;
  if (err instanceof DevicesApiError) {
    switch (err.code) {
      case 'MAX_DEVICES_REACHED':
        return t.errorMaxDevices;
      case 'LINK_SESSION_EXPIRED':
      case 'LINK_SESSION_NOT_FOUND':
        return t.errorExpired;
      case 'LINK_KEY_MISMATCH':
        return t.errorKeyMismatch;
      case 'PRIMARY_DEVICE_REQUIRED':
        return t.errorPrimaryRequired;
      default:
        return t.errorGeneric;
    }
  }
  return t.errorGeneric;
}

/**
 * Authenticated device management screen: lists Primary + Linked Devices, approves QR link codes
 * (Primary only), and unlinks / logs out devices (M9 S4).
 */
export function LinkedDevicesScreen({ language, onBack }: LinkedDevicesScreenProps) {
  const t = getDevicesStrings(language);
  const engine = useDevicesEngine();
  const snapshot = useDevicesSnapshot();
  const [linkUri, setLinkUri] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [unlinkingId, setUnlinkingId] = useState<string | undefined>(undefined);
  const [feedback, setFeedback] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    void engine.refreshDevices().catch(() => undefined);
  }, [engine]);

  const currentDevice = snapshot.devices.find((d) => d.isCurrent);
  const isPrimary = currentDevice?.role === 'primary';

  const handleApprove = async () => {
    if (!linkUri.trim() || submitting) return;
    setSubmitting(true);
    setError(undefined);
    setFeedback(undefined);
    try {
      await engine.approveLinkUri(linkUri.trim());
      setLinkUri('');
      setFeedback(t.linkSuccess);
    } catch (err) {
      setError(mapDeviceError(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlink = async (deviceId: string) => {
    if (unlinkingId !== undefined) return;
    setUnlinkingId(deviceId);
    setError(undefined);
    try {
      await engine.unlinkDevice(deviceId);
    } catch (err) {
      setError(mapDeviceError(err, t));
    } finally {
      setUnlinkingId(undefined);
    }
  };

  return (
    <Stack testID="linked-devices-screen" tone="background" padding="lg" gap="md" grow>
      <Stack direction="row" align="center" justify="space-between">
        <Pressable testID="devices-back-button" onPress={onBack}>
          <Text variant="label" tone="accent">
            {t.back}
          </Text>
        </Pressable>
        <Text variant="title" tone="textPrimary">
          {t.title}
        </Text>
        <Box />
      </Stack>

      {isPrimary ? (
        <Box tone="surfaceRaised" radius="md" padding="md">
          <Stack gap="sm">
            <Text variant="label" tone="textPrimary">
              {t.linkNewTitle}
            </Text>
            <Input
              testID="link-uri-input"
              accessibilityLabel={t.linkNewTitle}
              value={linkUri}
              onChangeText={setLinkUri}
              placeholder={t.linkUriPlaceholder}
            />
            <Pressable
              testID="approve-link-button"
              disabled={submitting || linkUri.trim().length === 0}
              onPress={() => void handleApprove()}
            >
              <Text variant="label" tone="accent">
                {submitting ? t.approving : t.approveLink}
              </Text>
            </Pressable>
          </Stack>
        </Box>
      ) : null}

      {snapshot.historySyncPhase === 'importing' || snapshot.historySyncPhase === 'exporting' ? (
        <Text testID="history-sync-banner" variant="caption" tone="accent">
          {t.syncingHistory}
        </Text>
      ) : null}

      {snapshot.historySyncPhase === 'error' ? (
        <Pressable testID="retry-history-button" onPress={() => void engine.retryHistorySync()}>
          <Text variant="caption" tone="danger">
            {t.retryHistory}
          </Text>
        </Pressable>
      ) : null}

      {feedback ? (
        <Text testID="devices-feedback" variant="caption" tone="accent">
          {feedback}
        </Text>
      ) : null}

      {error ? (
        <Text testID="devices-error" variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}

      <Stack gap="sm">
        {snapshot.devices.map((device) => {
          const canUnlink =
            device.role !== 'primary' && (isPrimary || device.isCurrent);
          return (
            <DeviceListItem
              key={device.deviceId}
              testID={`device-item-${device.deviceId}`}
              name={device.name}
              roleLabel={device.role === 'primary' ? t.primaryRole : t.linkedRole}
              currentLabel={device.isCurrent ? t.thisDevice : undefined}
              subtitle={new Date(device.createdAt * 1000).toLocaleDateString()}
              unlinkLabel={canUnlink ? (device.isCurrent ? t.logout : t.unlink) : undefined}
              onUnlink={canUnlink ? () => void handleUnlink(device.deviceId) : undefined}
              unlinking={unlinkingId === device.deviceId}
            />
          );
        })}
      </Stack>
    </Stack>
  );
}
