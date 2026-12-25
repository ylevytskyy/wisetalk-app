import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import type { SemanticColor } from '@wisetalk/ui-tokens';
import type { ReactNode } from 'react';

export type MediaAttachmentKind = 'image' | 'voice' | 'video' | 'file';

export type MediaAttachmentTransferState =
  | 'uploading'
  | 'uploaded'
  | 'pending_download'
  | 'downloading'
  | 'ready'
  | 'failed';

export interface MediaAttachmentLabels {
  kindLabel?: string;
  downloadLabel?: string;
  cancelLabel?: string;
  retryLabel?: string;
  openLabel?: string;
  saveLabel?: string;
  uploadingLabel?: string;
  downloadingLabel?: string;
  failedLabel?: string;
}

export interface MediaAttachmentProps {
  kind: MediaAttachmentKind;
  fileName: string;
  metaText?: string;
  transferState: MediaAttachmentTransferState;
  /** Progress between 0 and 1 for uploading/downloading states. */
  progress?: number;
  /** Optional platform-rendered preview (image, video thumbnail, or audio element). */
  previewSlot?: ReactNode;
  /** Optional voice waveform amplitudes in [0, 1]. */
  waveform?: readonly number[];
  direction?: 'incoming' | 'outgoing';
  labels?: MediaAttachmentLabels;
  onDownload?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  onOpen?: () => void;
  onSave?: () => void;
  testID?: string;
}

const DEFAULT_KIND_LABELS: Record<MediaAttachmentKind, string> = {
  image: 'Image',
  voice: 'Voice note',
  video: 'Video',
  file: 'File',
};

const PROGRESS_SEGMENTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function clampProgress(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function waveformBarPadding(amplitude: number): 'xxs' | 'xs' | 'sm' {
  if (amplitude >= 0.7) return 'sm';
  if (amplitude >= 0.35) return 'xs';
  return 'xxs';
}

/**
 * Tokenized media attachment card for images, voice notes, video, and generic files.
 * Renders platform previews via `previewSlot` so `libs/ui/components` stays free of direct RN imports.
 */
export function MediaAttachment({
  kind,
  fileName,
  metaText,
  transferState,
  progress,
  previewSlot,
  waveform,
  direction = 'incoming',
  labels,
  onDownload,
  onCancel,
  onRetry,
  onOpen,
  onSave,
  testID,
}: MediaAttachmentProps) {
  const outgoing = direction === 'outgoing';
  const cardTone: SemanticColor = outgoing ? 'accentPressed' : 'surface';
  const primaryInk: SemanticColor = outgoing ? 'textOnAccent' : 'textPrimary';
  const secondaryInk: SemanticColor = outgoing ? 'textOnAccent' : 'textSecondary';
  const badgeTone: SemanticColor = outgoing ? 'accent' : 'surfaceRaised';
  const barFilledTone: SemanticColor = outgoing ? 'textOnAccent' : 'accent';
  const barEmptyTone: SemanticColor = outgoing ? 'accent' : 'border';

  const kindLabel = labels?.kindLabel ?? DEFAULT_KIND_LABELS[kind];
  const downloadLabel = labels?.downloadLabel ?? 'Download';
  const cancelLabel = labels?.cancelLabel ?? 'Cancel';
  const retryLabel = labels?.retryLabel ?? 'Retry';
  const openLabel = labels?.openLabel ?? 'Open';
  const saveLabel = labels?.saveLabel ?? 'Save';
  const uploadingLabel = labels?.uploadingLabel ?? 'Uploading';
  const downloadingLabel = labels?.downloadingLabel ?? 'Downloading';
  const failedLabel = labels?.failedLabel ?? 'Transfer failed';

  const normalizedProgress = clampProgress(progress);
  const progressPercent = Math.round(normalizedProgress * 100);
  const filledSegments = Math.round(normalizedProgress * PROGRESS_SEGMENTS.length);
  const isTransferring = transferState === 'uploading' || transferState === 'downloading';
  const isReady = transferState === 'ready' || transferState === 'uploaded';

  return (
    <Stack testID={testID} tone={cardTone} radius="md" padding="sm" gap="xs">
      {previewSlot !== undefined ? <Box radius="sm">{previewSlot}</Box> : null}

      <Stack direction="row" align="center" gap="xs">
        <Box tone={badgeTone} radius="sm" padding="xs">
          <Text variant="caption" tone={primaryInk}>
            {kindLabel}
          </Text>
        </Box>
        <Stack grow gap="xxs">
          <Text variant="label" tone={primaryInk} numberOfLines={1}>
            {fileName}
          </Text>
          {metaText !== undefined ? (
            <Text variant="caption" tone={secondaryInk} numberOfLines={1}>
              {metaText}
            </Text>
          ) : null}
        </Stack>
      </Stack>

      {kind === 'voice' && waveform !== undefined && waveform.length > 0 ? (
        <Stack
          testID={testID === undefined ? undefined : `${testID}-waveform`}
          direction="row"
          align="flex-end"
          gap="xxs"
        >
          {waveform.slice(0, 24).map((amp, idx) => (
            <Box
              key={idx}
              testID={testID === undefined ? undefined : `${testID}-waveform-bar`}
              tone={barFilledTone}
              radius="pill"
              padding={waveformBarPadding(amp)}
            />
          ))}
        </Stack>
      ) : null}

      {isTransferring ? (
        <Stack testID={testID === undefined ? undefined : `${testID}-progress`} gap="xs">
          <Text variant="caption" tone={secondaryInk}>
            {`${transferState === 'uploading' ? uploadingLabel : downloadingLabel} ${progressPercent}%`}
          </Text>
          <Stack direction="row" gap="xxs">
            {PROGRESS_SEGMENTS.map((seg) => (
              <Box
                key={seg}
                grow
                padding="xxs"
                radius="pill"
                tone={seg < filledSegments ? barFilledTone : barEmptyTone}
              />
            ))}
          </Stack>
          {transferState === 'uploading' && onCancel !== undefined ? (
            <Pressable testID="media-cancel-btn" tone="danger" accessibilityLabel={cancelLabel} onPress={onCancel}>
              <Text variant="label" tone="textOnAccent">
                {cancelLabel}
              </Text>
            </Pressable>
          ) : null}
        </Stack>
      ) : null}

      {transferState === 'pending_download' && onDownload !== undefined ? (
        <Pressable testID="media-download-btn" tone="accent" accessibilityLabel={downloadLabel} onPress={onDownload}>
          <Text variant="label" tone="textOnAccent">
            {downloadLabel}
          </Text>
        </Pressable>
      ) : null}

      {transferState === 'failed' ? (
        <Stack gap="xs">
          <Text variant="caption" tone={outgoing ? 'textOnAccent' : 'danger'}>
            {failedLabel}
          </Text>
          {onRetry !== undefined ? (
            <Pressable testID="media-retry-btn" tone="danger" accessibilityLabel={retryLabel} onPress={onRetry}>
              <Text variant="label" tone="textOnAccent">
                {retryLabel}
              </Text>
            </Pressable>
          ) : null}
        </Stack>
      ) : null}

      {isReady && (onOpen !== undefined || onSave !== undefined) ? (
        <Stack direction="row" gap="xs">
          {onOpen !== undefined ? (
            <Pressable testID="media-open-btn" tone="accent" accessibilityLabel={openLabel} onPress={onOpen}>
              <Text variant="label" tone="textOnAccent">
                {openLabel}
              </Text>
            </Pressable>
          ) : null}
          {onSave !== undefined ? (
            <Pressable testID="media-save-btn" tone="plain" accessibilityLabel={saveLabel} onPress={onSave}>
              <Text variant="label" tone={primaryInk}>
                {saveLabel}
              </Text>
            </Pressable>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );
}
