import { useCallback, useEffect, useState } from 'react';
import { QrCode } from '@wisetalk/ui-components';
import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import type { DevicesEngine } from '../devices-engine';
import { getDevicesStrings } from '../i18n';

export interface LinkDeviceAuthScreenProps {
  engine: DevicesEngine;
  deviceName: string;
  language?: string;
  onLinked: () => void;
  onBackToPhone: () => void;
}

/**
 * Unauthenticated QR linking screen for new Linked Devices (web / tablet) (M9 S4).
 */
export function LinkDeviceAuthScreen({
  engine,
  deviceName,
  language,
  onLinked,
  onBackToPhone,
}: LinkDeviceAuthScreenProps) {
  const t = getDevicesStrings(language);
  const [uri, setUri] = useState<string>('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [statusText, setStatusText] = useState<string>(t.waitingApproval);

  const startSession = useCallback(async () => {
    setError(undefined);
    setStatusText(t.waitingApproval);
    try {
      const created = await engine.startLinkSession(deviceName);
      setUri(created.uri);
    } catch {
      setError(t.errorGeneric);
    }
  }, [deviceName, engine, t.errorGeneric, t.waitingApproval]);

  useEffect(() => {
    void startSession();
  }, [startSession]);

  useEffect(() => {
    if (!uri) return;
    let active = true;
    const interval = setInterval(() => {
      if (!active) return;
      void engine
        .pollCompleteLinkSession()
        .then((res) => {
          if (!active) return;
          if (res === 'approved') {
            clearInterval(interval);
            setStatusText(t.syncingHistory);
            onLinked();
          }
        })
        .catch(() => {
          // Session may have expired; user can refresh QR.
        });
    }, 600);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [engine, onLinked, t.syncingHistory, uri]);

  return (
    <Stack testID="link-device-auth-screen" tone="background" padding="lg" gap="md" align="center" grow>
      <Text variant="title" tone="textPrimary">
        {t.linkAuthTitle}
      </Text>
      <Text variant="body" tone="textMuted">
        {t.linkAuthSubtitle}
      </Text>

      {uri ? (
        <Stack gap="sm" align="center">
          <QrCode value={uri} size={220} testID="link-device-qr" />
          <Box tone="surfaceRaised" radius="sm" padding="sm">
            <Text variant="caption" tone="textMuted">
              {t.linkCodeLabel}
            </Text>
            <Text testID="link-code-value" variant="caption" tone="textPrimary" selectable>
              {uri}
            </Text>
          </Box>
        </Stack>
      ) : null}

      <Text testID="link-device-status" variant="caption" tone="textMuted">
        {statusText}
      </Text>

      {error ? (
        <Text testID="link-device-error" variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}

      <Stack direction="row" gap="md">
        <Pressable testID="refresh-qr-button" onPress={() => void startSession()}>
          <Text variant="label" tone="accent">
            {t.refreshQr}
          </Text>
        </Pressable>
        <Pressable testID="back-to-phone-button" onPress={onBackToPhone}>
          <Text variant="label" tone="textMuted">
            {t.backToPhone}
          </Text>
        </Pressable>
      </Stack>
    </Stack>
  );
}
