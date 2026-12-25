import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useEffect, useState } from 'react';
import { Image, Modal, Platform } from 'react-native';

import { useChatT } from '../i18n';
import { createBlobObjectUrl, revokeBlobObjectUrl } from './media-adapters';

export interface MediaViewerModalProps {
  kind: 'image' | 'video';
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  onClose: () => void;
  onSave?: () => void;
  createObjectUrl?: (bytes: Uint8Array, mimeType: string) => string;
  revokeObjectUrl?: (url: string) => void;
}

const WEB_MEDIA_STYLE = {
  maxWidth: '100%',
  maxHeight: '75vh',
  objectFit: 'contain' as const,
};

/**
 * Fullscreen modal for viewing decrypted images and playing decrypted videos from MediaCache.
 * Immediately revokes its `blob:` URL on close or unmount.
 */
export function MediaViewerModal({
  kind,
  fileName,
  mimeType,
  bytes,
  onClose,
  onSave,
  createObjectUrl = createBlobObjectUrl,
  revokeObjectUrl = revokeBlobObjectUrl,
}: MediaViewerModalProps) {
  const { t } = useChatT();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    const url = createObjectUrl(bytes, mimeType);
    setObjectUrl(url);
    return () => {
      revokeObjectUrl(url);
    };
  }, [bytes, mimeType, createObjectUrl, revokeObjectUrl]);

  const isWeb = Platform.OS === 'web';
  const isImage = kind === 'image';

  const mediaElement =
    objectUrl === null ? null : isWeb ? (
      isImage ? (
        <img src={objectUrl} alt={t('media.viewerImageAlt')} style={WEB_MEDIA_STYLE} />
      ) : (
        <video src={objectUrl} controls style={WEB_MEDIA_STYLE} />
      )
    ) : isImage ? (
      <Image
        source={{ uri: objectUrl }}
        accessibilityLabel={t('media.viewerImageAlt')}
      style={{ width: 320, height: 320 }}
      resizeMode="contain"
    />
  ) : (
    <Text variant="body" tone="textOnAccent">
      {fileName}
    </Text>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Stack testID="media-viewer-modal" tone="scrim" padding="lg" gap="md" grow justify="space-between">
        <Stack direction="row" align="center" justify="space-between" gap="sm" tone="surface" radius="md" padding="sm">
          <Stack grow>
            <Text variant="label" tone="textPrimary" numberOfLines={1}>
              {fileName}
            </Text>
          </Stack>
          {onSave !== undefined ? (
            <Pressable testID="media-save-btn" tone="plain" accessibilityLabel={t('media.viewerSave')} onPress={onSave}>
              <Text variant="label" tone="accent">
                {t('media.viewerSave')}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            testID="media-viewer-close"
            tone="accent"
            accessibilityLabel={t('media.viewerClose')}
            onPress={onClose}
          >
            <Text variant="label" tone="textOnAccent">
              {t('media.viewerClose')}
            </Text>
          </Pressable>
        </Stack>

        <Stack grow align="center" justify="center">
          {mediaElement}
        </Stack>
      </Stack>
    </Modal>
  );
}
