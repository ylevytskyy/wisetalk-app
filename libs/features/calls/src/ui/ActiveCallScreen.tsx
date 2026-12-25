import type { CallErrorCode, RemoteTrackInfo } from '@wisetalk/client-calls';
import {
  CallControls,
  ParticipantGrid,
  ParticipantTile,
  type ParticipantGridItem,
} from '@wisetalk/ui-components';
import { Box, Pressable, Sheet, Stack, Text } from '@wisetalk/ui-primitives';
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { useCall } from '../context';
import { useCallsT, type CallsTranslationKey } from '../i18n';

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1000,
  },
});

const WEB_VIDEO_STYLE = {
  width: 220,
  height: 165,
  borderRadius: 12,
  objectFit: 'cover' as const,
};

interface AttachableTrack {
  attach?: (element?: HTMLMediaElement) => HTMLMediaElement;
  detach?: (element?: HTMLMediaElement) => HTMLMediaElement[];
}

function WebRemoteMediaElement({ trackInfo }: { trackInfo: RemoteTrackInfo }) {
  const ref = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    const attachable = trackInfo.track as AttachableTrack | null | undefined;
    if (!el || typeof attachable?.attach !== 'function') return;
    attachable.attach(el);
    return () => {
      if (typeof attachable.detach === 'function') {
        attachable.detach(el);
      }
    };
  }, [trackInfo.track]);

  if (trackInfo.kind === 'video') {
    return (
      <video
        ref={ref as React.RefObject<HTMLVideoElement | null>}
        data-testid={`remote-video-${trackInfo.trackSid}`}
        autoPlay
        playsInline
        style={WEB_VIDEO_STYLE}
      />
    );
  }
  return <audio ref={ref as React.RefObject<HTMLAudioElement | null>} autoPlay />;
}

function WebLocalVideoElement({ track }: { track: unknown }) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    const attachable = track as AttachableTrack | null | undefined;
    if (!el || typeof attachable?.attach !== 'function') return;
    attachable.attach(el);
    return () => {
      if (typeof attachable.detach === 'function') {
        attachable.detach(el);
      }
    };
  }, [track]);

  return (
    <video
      ref={ref}
      data-testid="local-video-self"
      autoPlay
      playsInline
      muted
      style={WEB_VIDEO_STYLE}
    />
  );
}

function mapErrorOrEndKey(
  errorCode: CallErrorCode | null,
  endReason: string | null,
): CallsTranslationKey | null {
  if (errorCode !== null) {
    switch (errorCode) {
      case 'CALLEE_BUSY':
      case 'CALLER_BUSY':
        return 'errors.busy';
      case 'EPOCH_MISMATCH':
        return 'errors.epoch_mismatch';
      case 'E2EE_REQUIRED':
        return 'errors.e2ee_required';
      case 'NOT_A_MEMBER':
      case 'FORBIDDEN':
        return 'errors.not_a_member';
      case 'CALL_FULL':
        return 'errors.call_full';
      case 'GROUP_CALL_ALREADY_ACTIVE':
        return 'errors.already_active';
      default:
        return 'errors.generic';
    }
  }
  if (endReason === 'declined') return 'errors.declined';
  if (endReason === 'missed') return 'errors.missed';
  return null;
}

/**
 * Full-screen active call UI covering 1:1 DMs and multi-participant Group Calls (≤ 8 video
 * tiles on screen + participant roster sheet up to 32).
 */
export function ActiveCallScreen() {
  const {
    snapshot,
    peerName,
    resolveParticipantName,
    cancelCall,
    endCall,
    leaveGroupCall,
    toggleMute,
    toggleSpeaker,
    toggleCamera,
    flipCamera,
    upgradeToVideo,
    reset,
  } = useCall();
  const { t } = useCallsT();
  const [rosterOpen, setRosterOpen] = useState(false);

  if (snapshot.phase === 'idle' || snapshot.phase === 'incoming_ringing') {
    return null;
  }

  const errorKey = mapErrorOrEndKey(snapshot.errorCode, snapshot.endReason);
  const shouldShowEndedBanner =
    snapshot.phase === 'ended' &&
    (snapshot.errorCode !== null ||
      (snapshot.direction === 'outgoing' && (snapshot.endReason === 'declined' || snapshot.endReason === 'missed')));

  if (snapshot.phase === 'ended' && !shouldShowEndedBanner) {
    return null;
  }

  const isGroup = snapshot.callKind === 'group';
  const displayPeer = peerName ?? t('participant.peerFallback');
  const statusText = (() => {
    switch (snapshot.phase) {
      case 'outgoing_ringing':
        return t('status.outgoingRinging');
      case 'connecting':
        return t('status.connecting');
      case 'active':
        return t('status.active');
      case 'ended':
        return t('status.ended');
    }
  })();

  const remoteAudios = snapshot.remoteTracks.filter((tr) => tr.kind === 'audio');
  const remoteVideos = snapshot.remoteTracks.filter((tr) => tr.kind === 'video');
  const firstRemoteVideo = remoteVideos[0];
  const localVideoTrack = (snapshot.localTracks ?? []).find((tr) => tr.kind === 'video');

  const dmVideoSlot =
    firstRemoteVideo !== undefined && Platform.OS === 'web' ? (
      <WebRemoteMediaElement trackInfo={firstRemoteVideo} />
    ) : undefined;

  const groupGridItems: ParticipantGridItem[] = (() => {
    if (!isGroup) return [];
    const byDevice = new Map<string, ParticipantGridItem>();
    byDevice.set('__self__', {
      id: 'self',
      name: t('participant.you'),
      muted: snapshot.muted,
      speaking: false,
      hasVideo: !snapshot.cameraOff,
      videoSlot:
        !snapshot.cameraOff && localVideoTrack !== undefined && Platform.OS === 'web' ? (
          <WebLocalVideoElement track={localVideoTrack.track} />
        ) : undefined,
    });

    const videoByIdentity = new Map<string, RemoteTrackInfo>();
    for (const v of remoteVideos) {
      videoByIdentity.set(v.participantIdentity, v);
    }

    const remoteIds = new Set<string>([
      ...snapshot.remoteParticipants,
      ...snapshot.participants.map((p) => p.deviceId),
      ...remoteVideos.map((v) => v.participantIdentity),
    ]);

    for (const devId of remoteIds) {
      if (!devId || (snapshot.localDeviceId !== null && devId === snapshot.localDeviceId)) continue;
      const state = snapshot.participants.find((p) => p.deviceId === devId);
      const vid = videoByIdentity.get(devId);
      const resolvedName =
        resolveParticipantName?.(snapshot.conversationId, state?.accountId ?? null, devId) ??
        t('participant.peerFallback');
      byDevice.set(devId, {
        id: devId,
        name: resolvedName,
        muted: state?.muted ?? false,
        speaking: state?.speaking ?? false,
        hasVideo: vid !== undefined || (state?.videoOn ?? false),
        videoSlot:
          vid !== undefined && Platform.OS === 'web' ? (
            <WebRemoteMediaElement trackInfo={vid} />
          ) : undefined,
      });
    }

    return [...byDevice.values()];
  })();

  const handleEnd = () => {
    if (isGroup) {
      void leaveGroupCall().catch(() => undefined);
    } else if (snapshot.phase === 'outgoing_ringing') {
      void cancelCall().catch(() => undefined);
    } else {
      void endCall().catch(() => undefined);
    }
  };

  return (
    <View testID="active-call-screen" style={styles.overlay}>
      <Box tone="background" padding="xxl" grow>
        <Stack align="center" justify="space-between" gap="xl" grow>
          <Stack align="center" gap="xs">
            {isGroup ? (
              <Text testID="call-group-title" variant="title">
                {displayPeer}
              </Text>
            ) : null}
            <Text testID="call-status" variant="label" tone="textSecondary">
              {statusText}
            </Text>
            <Text testID="call-e2ee-badge" variant="caption" tone="success">
              {t('status.encrypted')}
            </Text>
          </Stack>

          {isGroup ? (
            <ParticipantGrid
              testID="group-call-grid"
              participants={groupGridItems}
              labels={{
                muted: t('participant.muted'),
                speaking: t('participant.speaking'),
              }}
              rosterLabel={t('group.participantCount', { count: groupGridItems.length })}
              onOpenRoster={() => setRosterOpen(true)}
            />
          ) : (
            <ParticipantTile
              testID="call-peer-tile"
              name={displayPeer}
              speaking={snapshot.phase === 'active' && snapshot.remoteParticipants.length > 0}
              videoSlot={dmVideoSlot}
              labels={{
                muted: t('participant.muted'),
                speaking: t('participant.speaking'),
              }}
            />
          )}

          {Platform.OS === 'web'
            ? remoteAudios.map((audioTrack) => (
                <WebRemoteMediaElement key={audioTrack.trackSid} trackInfo={audioTrack} />
              ))
            : null}

          {shouldShowEndedBanner && errorKey !== null ? (
            <Stack align="center" gap="md">
              <Text testID="call-error-message" variant="body" tone="danger" accessibilityRole="alert">
                {t(errorKey)}
              </Text>
              <Pressable testID="call-dismiss" accessibilityLabel={t('controls.dismiss')} onPress={reset}>
                <Text variant="bodyStrong" tone="textOnAccent">
                  {t('controls.dismiss')}
                </Text>
              </Pressable>
            </Stack>
          ) : (
            <Stack align="center" gap="md">
              {snapshot.phase === 'active' && snapshot.callType === 'audio' ? (
                <Pressable
                  testID="call-upgrade-video"
                  tone="plain"
                  accessibilityLabel={t('controls.upgradeToVideo')}
                  onPress={() => {
                    void upgradeToVideo().catch(() => undefined);
                  }}
                >
                  <Text variant="label" tone="accent">
                    {t('controls.upgradeToVideo')}
                  </Text>
                </Pressable>
              ) : null}

              <CallControls
                muted={snapshot.muted}
                cameraOff={snapshot.cameraOff}
                speakerOn={snapshot.speakerOn}
                onToggleMute={() => {
                  void toggleMute().catch(() => undefined);
                }}
                onToggleCamera={() => {
                  void toggleCamera().catch(() => undefined);
                }}
                onToggleSpeaker={() => {
                  void toggleSpeaker().catch(() => undefined);
                }}
                onFlipCamera={
                  !snapshot.cameraOff
                    ? () => {
                        void flipCamera().catch(() => undefined);
                      }
                    : undefined
                }
                onEnd={handleEnd}
                labels={{
                  mute: t('controls.mute'),
                  camera: t('controls.camera'),
                  speaker: t('controls.speaker'),
                  flipCamera: t('controls.flipCamera'),
                  end: isGroup
                    ? t('controls.leave')
                    : snapshot.phase === 'outgoing_ringing'
                      ? t('controls.cancel')
                      : t('controls.end'),
                }}
              />
            </Stack>
          )}
        </Stack>
      </Box>

      {isGroup ? (
        <Sheet
          visible={rosterOpen}
          accessibilityLabel={t('group.rosterTitle', { count: groupGridItems.length })}
          onClose={() => setRosterOpen(false)}
        >
          <Stack gap="sm" padding="md">
            <Text variant="title">{t('group.rosterTitle', { count: groupGridItems.length })}</Text>
            {groupGridItems.map((item) => (
              <Stack key={item.id} direction="row" justify="space-between" align="center">
                <Text variant="body">{item.name}</Text>
                {item.muted ? (
                  <Text variant="caption" tone="textMuted">
                    {t('participant.muted')}
                  </Text>
                ) : item.speaking ? (
                  <Text variant="caption" tone="success">
                    {t('participant.speaking')}
                  </Text>
                ) : null}
              </Stack>
            ))}
          </Stack>
        </Sheet>
      ) : null}
    </View>
  );
}
