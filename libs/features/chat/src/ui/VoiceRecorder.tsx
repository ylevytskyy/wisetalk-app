import { Box, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useEffect, useRef, useState } from 'react';

import { useChatT } from '../i18n';
import { formatMediaDuration } from './format-media';
import {
  createVoiceRecorder,
  type PickedMediaFile,
  type VoiceRecorderAdapter,
  type VoiceRecorderHandle,
} from './media-adapters';

export interface VoiceRecorderProps {
  recorder?: VoiceRecorderAdapter;
  onSendVoice: (file: PickedMediaFile) => void;
  onCancel: () => void;
}

function amplitudePadding(amp: number): 'xxs' | 'xs' | 'sm' {
  if (amp >= 0.7) return 'sm';
  if (amp >= 0.35) return 'xs';
  return 'xxs';
}

/**
 * Voice note recorder bar with live duration display, waveform preview, stop, cancel, and send controls.
 */
export function VoiceRecorder({ recorder, onSendVoice, onCancel }: VoiceRecorderProps) {
  const { t } = useChatT();
  const [recording, setRecording] = useState(true);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [waveform, setWaveform] = useState<number[]>([]);
  const [recordedFile, setRecordedFile] = useState<PickedMediaFile | null>(null);
  const handleRef = useRef<VoiceRecorderHandle | null>(null);
  // Set by Stop and Cancel: a recorder that starts after that must not keep the microphone.
  const endedRef = useRef(false);
  // The parent passes a new onCancel on every draw; that must not restart the recording.
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const adapter = recorder ?? createVoiceRecorder();
    let cancelled = false;
    const startedAt = Date.now();
    const tick = setInterval(() => {
      if (!cancelled) setElapsedMs(Date.now() - startedAt);
    }, 250);

    void adapter
      .start((amp) => {
        if (!cancelled) {
          setWaveform((prev) => [...prev.slice(-23), amp]);
        }
      })
      .then((handle) => {
        if (cancelled || endedRef.current) {
          void handle.cancel();
          return;
        }
        handleRef.current = handle;
      })
      .catch(() => {
        if (!cancelled && !endedRef.current) onCancelRef.current();
      });

    return () => {
      cancelled = true;
      clearInterval(tick);
      if (handleRef.current !== null) {
        const active = handleRef.current;
        handleRef.current = null;
        void active.cancel();
      }
    };
  }, [recorder]);

  const handleStop = async () => {
    if (endedRef.current) return;
    endedRef.current = true;
    const active = handleRef.current;
    handleRef.current = null;
    if (active === null) {
      // Nothing has been recorded yet, so there is nothing to send.
      onCancel();
      return;
    }
    setRecording(false);
    const file = await active.stop();
    if (file !== null) {
      setRecordedFile(file);
      if (file.durationMs !== undefined) setElapsedMs(file.durationMs);
      if (file.waveform !== undefined && file.waveform.length > 0) setWaveform(file.waveform);
    }
  };

  const handleCancel = async () => {
    endedRef.current = true;
    const active = handleRef.current;
    handleRef.current = null;
    if (active !== null) {
      await active.cancel();
    }
    onCancel();
  };

  const handleSend = () => {
    if (recordedFile === null) return;
    onSendVoice(recordedFile);
  };

  const durationText = formatMediaDuration(elapsedMs);

  return (
    <Stack testID="voice-recorder" tone="surfaceRaised" padding="sm" gap="xs">
      <Stack direction="row" align="center" justify="space-between" gap="sm">
        <Text testID="voice-recorder-duration" variant="label" tone="danger">
          {t('media.recordingStatus', { duration: durationText })}
        </Text>
        <Stack direction="row" align="flex-end" gap="xxs" testID="voice-recorder-waveform">
          {waveform.map((amp, idx) => (
            <Box key={idx} tone="accent" radius="pill" padding={amplitudePadding(amp)} />
          ))}
        </Stack>
      </Stack>

      <Stack direction="row" gap="sm" justify="flex-end">
        <Pressable
          testID="voice-recorder-cancel"
          tone="plain"
          accessibilityLabel={t('media.recordCancel')}
          onPress={() => void handleCancel()}
        >
          <Text variant="label" tone="danger">
            {t('media.recordCancel')}
          </Text>
        </Pressable>

        {recording ? (
          <Pressable
            testID="voice-recorder-stop"
            tone="danger"
            accessibilityLabel={t('media.recordStop')}
            onPress={() => void handleStop()}
          >
            <Text variant="label" tone="textOnAccent">
              {t('media.recordStop')}
            </Text>
          </Pressable>
        ) : (
          <Pressable
            testID="voice-recorder-send"
            tone="accent"
            disabled={recordedFile === null}
            accessibilityLabel={t('media.recordSend')}
            onPress={handleSend}
          >
            <Text variant="label" tone="textOnAccent">
              {t('media.recordSend')}
            </Text>
          </Pressable>
        )}
      </Stack>
    </Stack>
  );
}
