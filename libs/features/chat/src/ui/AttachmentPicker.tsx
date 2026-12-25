import type { MediaKind } from '@wisetalk/client-store';
import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useRef, type ChangeEvent } from 'react';
import { Platform } from 'react-native';

import { useChatT } from '../i18n';
import { pickMedia, type PickedMediaFile } from './media-adapters';

export interface AttachmentPickerProps {
  visible: boolean;
  disabled?: boolean;
  onSelectMedia: (file: PickedMediaFile) => void;
  onStartVoice: () => void;
  onClose: () => void;
  /** Optional override for unit tests. */
  pickMediaFn?: (kind: MediaKind) => Promise<PickedMediaFile | null>;
}

const HIDDEN_INPUT_STYLE = {
  position: 'absolute' as const,
  width: 1,
  height: 1,
  opacity: 0,
  overflow: 'hidden' as const,
  pointerEvents: 'none' as const,
};

/**
 * Attachment picker for Image, Video, Voice note, and File.
 * On web, keeps accessible hidden `<input type="file">` elements mounted with stable `data-testid`s
 * so both real file dialogs and Playwright `setInputFiles` work seamlessly.
 */
export function AttachmentPicker({
  visible,
  disabled = false,
  onSelectMedia,
  onStartVoice,
  onClose,
  pickMediaFn = pickMedia,
}: AttachmentPickerProps) {
  const { t } = useChatT();
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleWebFileChange = (kind: MediaKind) => async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const buffer = await file.arrayBuffer();
    onSelectMedia({
      mediaKind: kind,
      bytes: new Uint8Array(buffer),
      mimeType: file.type || 'application/octet-stream',
      fileName: file.name || `attachment-${Date.now()}`,
    });
    onClose();
  };

  const handleChoose = async (kind: MediaKind) => {
    if (disabled) return;
    if (kind === 'voice') {
      onStartVoice();
      onClose();
      return;
    }
    if (Platform.OS === 'web') {
      const target =
        kind === 'image' ? imageInputRef.current : kind === 'video' ? videoInputRef.current : fileInputRef.current;
      target?.click();
      return;
    }
    const picked = await pickMediaFn(kind);
    if (picked !== null) {
      onSelectMedia(picked);
      onClose();
    }
  };

  const isWeb = Platform.OS === 'web';

  return (
    <>
      {isWeb ? (
        <>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            data-testid="media-input-image"
            style={HIDDEN_INPUT_STYLE}
            onChange={(ev) => void handleWebFileChange('image')(ev)}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept="video/*"
            data-testid="media-input-video"
            style={HIDDEN_INPUT_STYLE}
            onChange={(ev) => void handleWebFileChange('video')(ev)}
          />
          <input
            ref={voiceInputRef}
            type="file"
            accept="audio/*"
            data-testid="media-input-voice"
            style={HIDDEN_INPUT_STYLE}
            onChange={(ev) => void handleWebFileChange('voice')(ev)}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="*/*"
            data-testid="media-input-file"
            style={HIDDEN_INPUT_STYLE}
            onChange={(ev) => void handleWebFileChange('file')(ev)}
          />
        </>
      ) : null}

      {visible ? (
        <Stack testID="attachment-picker" tone="surfaceRaised" padding="sm" gap="xs">
          <Stack direction="row" align="center" justify="space-between" gap="xs">
            <Text variant="label" tone="textSecondary">
              {t('media.pickerTitle')}
            </Text>
            <Pressable
              testID="attachment-picker-close"
              tone="plain"
              accessibilityLabel={t('media.pickerClose')}
              onPress={onClose}
            >
              <Text variant="label" tone="accent">
                {t('media.pickerClose')}
              </Text>
            </Pressable>
          </Stack>
          <Stack direction="row" gap="xs">
            <Pressable
              testID="attach-option-image"
              tone="plain"
              disabled={disabled}
              accessibilityLabel={t('media.attachImage')}
              onPress={() => void handleChoose('image')}
            >
              <Text variant="label" tone="accent">
                {t('media.attachImage')}
              </Text>
            </Pressable>
            <Pressable
              testID="attach-option-video"
              tone="plain"
              disabled={disabled}
              accessibilityLabel={t('media.attachVideo')}
              onPress={() => void handleChoose('video')}
            >
              <Text variant="label" tone="accent">
                {t('media.attachVideo')}
              </Text>
            </Pressable>
            <Pressable
              testID="attach-option-voice"
              tone="plain"
              disabled={disabled}
              accessibilityLabel={t('media.attachVoice')}
              onPress={() => void handleChoose('voice')}
            >
              <Text variant="label" tone="accent">
                {t('media.attachVoice')}
              </Text>
            </Pressable>
            <Pressable
              testID="attach-option-file"
              tone="plain"
              disabled={disabled}
              accessibilityLabel={t('media.attachFile')}
              onPress={() => void handleChoose('file')}
            >
              <Text variant="label" tone="accent">
                {t('media.attachFile')}
              </Text>
            </Pressable>
          </Stack>
        </Stack>
      ) : null}
    </>
  );
}
