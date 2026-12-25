import type {
  MediaKind,
  MessageReceiptStatus,
  StoredGroupSystemEvent,
  StoredMediaAttachment,
  StoredMessage,
} from '@wisetalk/client-store';
import { CallEventBubble, useOptionalCall } from '@wisetalk/features-calls';
import {
  Composer,
  GroupCallBanner,
  MediaAttachment,
  MessageListRow,
  SystemEventRow,
  TypingIndicator,
  type ReceiptState,
} from '@wisetalk/ui-components';
import { Divider, Pressable, Stack, Text } from '@wisetalk/ui-primitives';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Platform, ScrollView } from 'react-native';

import { useChatEngine, useChatSnapshot } from '../context';
import { useChatT, type ChatTranslationKey } from '../i18n';
import { resolvePersonName } from '../person-name';
import { AttachmentPicker } from './AttachmentPicker';
import { formatMediaMeta, mapMediaErrorToKey } from './format-media';
import { formatShortTime } from './format-time';
import {
  createBlobObjectUrl,
  revokeBlobObjectUrl,
  saveBlobToDevice,
  type PickedMediaFile,
} from './media-adapters';
import { MediaViewerModal } from './MediaViewerModal';
import { VoiceRecorder } from './VoiceRecorder';

export interface ChatScreenProps {
  conversationId: string;
  onBack?: () => void;
  onStartCall?: (callType: 'audio' | 'video') => void;
  /** Invoked when tapping the header of a group conversation to open Group Info. */
  onOpenGroupInfo?: (conversationId: string) => void;
}

interface ActiveViewer {
  kind: 'image' | 'video';
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

const TYPING_THROTTLE_MS = 2_000;

const WEB_INLINE_IMAGE_STYLE = {
  maxWidth: 220,
  maxHeight: 220,
  borderRadius: 8,
  display: 'block' as const,
};

const WEB_BLURRED_THUMB_STYLE = {
  ...WEB_INLINE_IMAGE_STYLE,
  filter: 'blur(6px)',
};

const WEB_AUDIO_STYLE = {
  width: 220,
  height: 36,
};

function mapReceiptStatus(status: MessageReceiptStatus): ReceiptState | undefined {
  if (status === 'sending') return undefined;
  return status;
}

function kindLabelKey(kind: MediaKind): ChatTranslationKey {
  switch (kind) {
    case 'image':
      return 'media.kindImage';
    case 'voice':
      return 'media.kindVoice';
    case 'video':
      return 'media.kindVideo';
    case 'file':
      return 'media.kindFile';
  }
}

interface MediaMessageCardProps {
  message: StoredMessage;
  media: StoredMediaAttachment;
  progress?: number;
  onDownload: (messageId: string) => void;
  onCancel: (messageId: string) => void;
  onRetry: (message: StoredMessage) => void;
  onOpenViewer: (media: StoredMediaAttachment) => void;
  onSave: (media: StoredMediaAttachment) => void;
}

function MediaMessageCard({
  message,
  media,
  progress,
  onDownload,
  onCancel,
  onRetry,
  onOpenViewer,
  onSave,
}: MediaMessageCardProps) {
  const engine = useChatEngine();
  const { t } = useChatT();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  const isReady = media.transferState === 'ready' || media.transferState === 'uploaded';
  const shouldLoadInline = isReady && (media.mediaKind === 'image' || media.mediaKind === 'voice') && media.blobId.length > 0;

  useEffect(() => {
    if (!shouldLoadInline) {
      setObjectUrl(null);
      return;
    }
    let active = true;
    let createdUrl: string | null = null;

    void engine
      .getCachedMedia(media.blobId)
      .then((cached) => {
        if (!active || cached === null) return;
        createdUrl = createBlobObjectUrl(cached.bytes, cached.mimeType);
        setObjectUrl(createdUrl);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      if (createdUrl !== null) {
        revokeBlobObjectUrl(createdUrl);
      }
    };
  }, [engine, media.blobId, shouldLoadInline]);

  const thumbnailUri =
    media.thumbnailBase64 !== undefined && media.thumbnailBase64.length > 0
      ? `data:image/jpeg;base64,${media.thumbnailBase64}`
      : null;

  const previewSlot = (() => {
    if (media.mediaKind === 'image') {
      if (objectUrl !== null) {
        return Platform.OS === 'web' ? (
          <img src={objectUrl} alt={t('media.viewerImageAlt')} style={WEB_INLINE_IMAGE_STYLE} />
        ) : (
          <Image
            source={{ uri: objectUrl }}
            accessibilityLabel={t('media.viewerImageAlt')}
            style={{ width: 200, height: 150 }}
            resizeMode="cover"
          />
        );
      }
      if (thumbnailUri !== null) {
        return Platform.OS === 'web' ? (
          <img src={thumbnailUri} alt={t('media.viewerImageAlt')} style={WEB_BLURRED_THUMB_STYLE} />
        ) : (
          <Image
            source={{ uri: thumbnailUri }}
            accessibilityLabel={t('media.viewerImageAlt')}
            blurRadius={6}
            style={{ width: 200, height: 150 }}
            resizeMode="cover"
          />
        );
      }
    }
    if (media.mediaKind === 'video' && thumbnailUri !== null) {
      return Platform.OS === 'web' ? (
        <img src={thumbnailUri} alt={t('media.viewerImageAlt')} style={WEB_BLURRED_THUMB_STYLE} />
      ) : (
        <Image
          source={{ uri: thumbnailUri }}
          accessibilityLabel={t('media.viewerImageAlt')}
          blurRadius={6}
          style={{ width: 200, height: 150 }}
          resizeMode="cover"
        />
      );
    }
    if (media.mediaKind === 'voice' && objectUrl !== null && Platform.OS === 'web') {
      return <audio controls src={objectUrl} style={WEB_AUDIO_STYLE} />;
    }
    return undefined;
  })();

  const canOpenViewer = isReady && (media.mediaKind === 'image' || media.mediaKind === 'video');
  const canSave = isReady && media.blobId.length > 0;

  return (
    <MediaAttachment
      testID={`media-attachment-${message.messageId}`}
      kind={media.mediaKind}
      fileName={media.fileName}
      metaText={formatMediaMeta(media.byteSize, media.durationMs)}
      transferState={media.transferState}
      progress={progress}
      previewSlot={previewSlot}
      waveform={media.waveform}
      direction={message.isOutgoing ? 'outgoing' : 'incoming'}
      labels={{
        kindLabel: t(kindLabelKey(media.mediaKind)),
        downloadLabel: t('media.download'),
        cancelLabel: t('media.cancel'),
        retryLabel: t('media.retry'),
        openLabel: media.mediaKind === 'video' ? t('media.play') : t('media.open'),
        saveLabel: t('media.save'),
        uploadingLabel: t('media.uploading'),
        downloadingLabel: t('media.downloading'),
        failedLabel: t('media.failed'),
      }}
      onDownload={media.transferState === 'pending_download' ? () => onDownload(message.messageId) : undefined}
      onCancel={media.transferState === 'uploading' ? () => onCancel(message.messageId) : undefined}
      onRetry={media.transferState === 'failed' ? () => onRetry(message) : undefined}
      onOpen={canOpenViewer ? () => onOpenViewer(media) : undefined}
      onSave={canSave && media.mediaKind === 'file' ? () => onSave(media) : undefined}
    />
  );
}

/** How close to the end of the list, in points, still counts as reading the newest message. */
const PINNED_TO_NEWEST_SLOP = 48;

/** 1:1 & Group E2EE chat screen with live presence/group header, decrypted message list, media attachments, receipt ticks, system events, typing indicator, and composer. */
export function ChatScreen({ conversationId, onBack, onStartCall, onOpenGroupInfo }: ChatScreenProps) {
  const engine = useChatEngine();
  const snapshot = useChatSnapshot();
  const callCtx = useOptionalCall();
  const { t } = useChatT();

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const [mediaErrorKey, setMediaErrorKey] = useState<ChatTranslationKey | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [activeViewer, setActiveViewer] = useState<ActiveViewer | null>(null);
  const markedReadRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<ScrollView>(null);
  // True while the reader is at (or near) the newest message. New messages and a smaller
  // viewport (keyboard opening) then keep the newest message in view; a reader who scrolled
  // up to older messages is left where they are.
  const pinnedToNewestRef = useRef(true);
  const scrollToNewestIfPinned = useCallback(() => {
    if (pinnedToNewestRef.current) scrollRef.current?.scrollToEnd({ animated: false });
  }, []);
  const lastTypingSentAtRef = useRef<number>(0);

  const conversation = snapshot.conversations.find((c) => c.conversationId === conversationId);
  const isGroup = conversation?.kind === 'group';
  const isGroupRemoved = isGroup && conversation?.group?.removed === true;
  const callConversationId = conversation?.groupId ?? conversationId;
  const activeGroupCall = isGroup ? callCtx?.snapshot.activeGroupCalls?.[callConversationId] : undefined;
  const isInThisGroupCall =
    isGroup &&
    callCtx !== undefined &&
    callCtx.snapshot.callKind === 'group' &&
    callCtx.snapshot.conversationId === callConversationId &&
    (callCtx.snapshot.phase === 'active' || callCtx.snapshot.phase === 'connecting');

  const refreshActiveGroupCall = callCtx?.refreshActiveGroupCall;
  useEffect(() => {
    if (!isGroup || isGroupRemoved || !refreshActiveGroupCall) return;
    void refreshActiveGroupCall(callConversationId).catch(() => undefined);
  }, [isGroup, isGroupRemoved, callConversationId, refreshActiveGroupCall]);
  const messages = snapshot.messagesByConversation[conversationId] ?? [];
  // When the reader's own message (text, media or voice) becomes the newest one, show it even if
  // they had scrolled up. Keyed on the message itself, so late scroll events can't undo it.
  const newestMessage = messages[messages.length - 1];
  const newestMessageId = newestMessage?.messageId;
  const newestIsOutgoing = newestMessage?.isOutgoing === true;
  const lastNewestMessageIdRef = useRef(newestMessageId);
  useEffect(() => {
    if (newestMessageId === lastNewestMessageIdRef.current) return;
    lastNewestMessageIdRef.current = newestMessageId;
    if (!newestIsOutgoing) return;
    pinnedToNewestRef.current = true;
    // Not animated: an animation's own scroll events would unpin the list mid-flight.
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [newestMessageId, newestIsOutgoing]);
  const isTyping = snapshot.typingByConversation[conversationId] === true;
  const typingSenders = snapshot.typingSendersByConversation?.[conversationId];
  const presence = !isGroup && conversation ? snapshot.presenceByAccount[conversation.peerAccountId] : undefined;
  const groupTitle = conversation?.group?.title;
  const peerName = isGroup
    ? groupTitle && groupTitle.length > 0
      ? groupTitle
      : t('chat.groupFallbackTitle')
    : (resolvePersonName(conversation?.peerAccountId, snapshot) ?? t('chat.peerFallback'));
  const groupMemberCountText = isGroup
    ? t('chat.groupMemberCount', { count: conversation?.group?.members.length ?? 0 })
    : undefined;

  const resolveSenderName = useCallback(
    (accountId: string): string => {
      if (snapshot.selfAccountId !== undefined && accountId === snapshot.selfAccountId) return t('chat.you');
      return resolvePersonName(accountId, snapshot) ?? t('chat.peerFallback');
    },
    [snapshot, t],
  );

  const formatSystemEvent = useCallback(
    (event: StoredGroupSystemEvent): string => {
      const actor = resolveSenderName(event.actorAccountId);
      const targets = (event.targetAccountIds ?? []).map(resolveSenderName).join(', ');
      switch (event.kind) {
        case 'created':
          return t('chat.systemCreated', { actor });
        case 'members_added':
          return t('chat.systemMembersAdded', { actor, targets });
        case 'member_removed':
          return t('chat.systemMemberRemoved', { actor, targets });
        case 'member_left':
          return t('chat.systemMemberLeft', { actor });
        case 'member_joined_via_invite':
          return t('chat.systemMemberJoinedInvite', { actor });
        case 'role_changed':
          return event.newRole === 'ADMIN'
            ? t('chat.systemRolePromoted', { actor, targets })
            : t('chat.systemRoleDemoted', { actor, targets });
        case 'metadata_updated':
          return event.newTitle !== undefined && event.newTitle.length > 0
            ? t('chat.systemMetadataTitleUpdated', { actor, title: event.newTitle })
            : t('chat.systemMetadataUpdated', { actor });
        case 'invite_revoked':
          return t('chat.systemInviteRevoked', { actor });
      }
    },
    [resolveSenderName, t],
  );

  useEffect(() => {
    if (!isGroup && conversation?.peerAccountId !== undefined && conversation.peerAccountId.length > 0) {
      engine.subscribePresence([conversation.peerAccountId]);
    }
  }, [engine, isGroup, conversation?.peerAccountId]);

  useEffect(() => {
    const unreadIncoming = messages
      .filter(
        (m) =>
          !m.isOutgoing &&
          m.systemEvent === undefined &&
          m.receiptStatus !== 'read' &&
          !markedReadRef.current.has(m.messageId),
      )
      .map((m) => m.messageId);
    if (unreadIncoming.length === 0) return;
    for (const id of unreadIncoming) markedReadRef.current.add(id);
    void engine.markRead(conversationId, unreadIncoming).catch(() => undefined);
  }, [engine, conversationId, messages]);

  const presenceText = (() => {
    if (presence === undefined) return undefined;
    if (presence.status === 'online') return t('chat.presenceOnline');
    if (presence.status === 'hidden') return t('chat.presenceHidden');
    if (presence.lastSeen !== undefined) {
      return t('chat.presenceLastSeen', { time: formatShortTime(presence.lastSeen * 1000) });
    }
    return t('chat.presenceOffline');
  })();

  const handleChangeText = (next: string) => {
    setDraft(next);
    if (sendError) setSendError(false);
    if (next.trim().length > 0) {
      const now = Date.now();
      if (now - lastTypingSentAtRef.current >= TYPING_THROTTLE_MS) {
        lastTypingSentAtRef.current = now;
        void engine.sendTyping(conversationId, 'typing').catch(() => undefined);
      }
    }
  };

  const handleSend = async () => {
    const body = draft.trim();
    if (body.length === 0 || sending) return;
    setSending(true);
    setSendError(false);
    setDraft('');
    lastTypingSentAtRef.current = 0;
    try {
      await engine.sendText(conversationId, body);
    } catch {
      setDraft(body);
      setSendError(true);
    } finally {
      setSending(false);
    }
  };

  const handleSelectMedia = useCallback(
    async (file: PickedMediaFile) => {
      setMediaErrorKey(null);
      setRecordingVoice(false);
      setPickerOpen(false);
      try {
        await engine.sendMedia(conversationId, {
          mediaKind: file.mediaKind,
          bytes: file.bytes,
          mimeType: file.mimeType,
          fileName: file.fileName,
          ...(file.durationMs !== undefined ? { durationMs: file.durationMs } : {}),
          ...(file.waveform !== undefined ? { waveform: file.waveform } : {}),
        });
      } catch (err) {
        setMediaErrorKey(mapMediaErrorToKey(err));
      }
    },
    [engine, conversationId],
  );

  const handleDownloadMedia = useCallback(
    (messageId: string) => {
      setMediaErrorKey(null);
      void engine.downloadMedia(messageId).catch((err) => {
        setMediaErrorKey(mapMediaErrorToKey(err));
      });
    },
    [engine],
  );

  const handleCancelUpload = useCallback(
    (messageId: string) => {
      void engine.cancelMediaUpload(messageId).catch(() => undefined);
    },
    [engine],
  );

  const handleRetryMedia = useCallback(
    (msg: StoredMessage) => {
      setMediaErrorKey(null);
      const promise = msg.isOutgoing ? engine.retryMediaUpload(msg.messageId) : engine.downloadMedia(msg.messageId);
      void promise.catch((err) => {
        setMediaErrorKey(mapMediaErrorToKey(err));
      });
    },
    [engine],
  );

  const handleOpenViewer = useCallback(
    (media: StoredMediaAttachment) => {
      if (media.mediaKind !== 'image' && media.mediaKind !== 'video') return;
      void engine
        .getCachedMedia(media.blobId)
        .then((cached) => {
          if (cached === null) return;
          setActiveViewer({
            kind: media.mediaKind === 'video' ? 'video' : 'image',
            fileName: media.fileName,
            mimeType: cached.mimeType,
            bytes: cached.bytes,
          });
        })
        .catch(() => undefined);
    },
    [engine],
  );

  const handleSaveMedia = useCallback(
    (media: StoredMediaAttachment) => {
      void engine
        .getCachedMedia(media.blobId)
        .then((cached) => {
          if (cached === null) return;
          return saveBlobToDevice(cached.bytes, cached.mimeType, media.fileName);
        })
        .catch(() => undefined);
    },
    [engine],
  );

  const groupTypingNames =
    isGroup && typingSenders !== undefined ? Object.keys(typingSenders).map(resolveSenderName) : [];
  const groupTypingLabel =
    groupTypingNames.length === 1
      ? t('chat.typingSingle', { name: groupTypingNames[0] })
      : groupTypingNames.length > 1
        ? t('chat.typingMultiple', { names: groupTypingNames.join(', ') })
        : undefined;

  const headerTitleBlock = (
    <Stack grow gap="xxs">
      <Text variant="bodyStrong" testID="chat-peer-name" numberOfLines={1}>
        {peerName}
      </Text>
      {isGroup && groupMemberCountText !== undefined ? (
        <Text variant="caption" tone="textSecondary" testID="chat-group-member-count">
          {groupMemberCountText}
        </Text>
      ) : presenceText !== undefined ? (
        <Text variant="caption" tone="textSecondary" testID="chat-presence">
          {presenceText}
        </Text>
      ) : null}
    </Stack>
  );

  return (
    <Stack testID="chat-screen" tone="background" grow>
      <Stack testID="chat-header" direction="row" align="center" gap="sm" padding="md" tone="surface">
        {onBack !== undefined ? (
          <Pressable testID="chat-back" tone="plain" accessibilityLabel={t('chat.back')} onPress={onBack}>
            <Text variant="label" tone="accent">
              {t('chat.back')}
            </Text>
          </Pressable>
        ) : null}
        {isGroup && onOpenGroupInfo !== undefined ? (
          <Stack grow>
            <Pressable
              testID="chat-group-header"
              tone="plain"
              stretch
              accessibilityLabel={peerName}
              onPress={() => onOpenGroupInfo(conversationId)}
            >
              {headerTitleBlock}
            </Pressable>
          </Stack>
        ) : isGroup ? (
          <Stack testID="chat-group-header" grow>
            {headerTitleBlock}
          </Stack>
        ) : (
          headerTitleBlock
        )}
        {!isGroupRemoved ? (
          <Stack direction="row" gap="xs" align="center">
            <Pressable
              testID="chat-call-audio"
              tone="plain"
              accessibilityLabel={t('chat.callAudio')}
              onPress={() => {
                if (onStartCall !== undefined) {
                  onStartCall('audio');
                } else if (isGroup) {
                  if (activeGroupCall !== undefined) {
                    void callCtx
                      ?.joinGroupCall(callConversationId, activeGroupCall.callId, activeGroupCall.callType)
                      .catch(() => undefined);
                  } else {
                    void callCtx?.startGroupCall(callConversationId, 'audio').catch(() => undefined);
                  }
                } else {
                  void callCtx?.startCall(callConversationId, 'audio').catch(() => undefined);
                }
              }}
            >
              <Text variant="label" tone="accent">
                {t('chat.callAudio')}
              </Text>
            </Pressable>
            <Pressable
              testID="chat-call-video"
              tone="plain"
              accessibilityLabel={t('chat.callVideo')}
              onPress={() => {
                if (onStartCall !== undefined) {
                  onStartCall('video');
                } else if (isGroup) {
                  if (activeGroupCall !== undefined) {
                    void callCtx
                      ?.joinGroupCall(callConversationId, activeGroupCall.callId, activeGroupCall.callType)
                      .catch(() => undefined);
                  } else {
                    void callCtx?.startGroupCall(callConversationId, 'video').catch(() => undefined);
                  }
                } else {
                  void callCtx?.startCall(callConversationId, 'video').catch(() => undefined);
                }
              }}
            >
              <Text variant="label" tone="accent">
                {t('chat.callVideo')}
              </Text>
            </Pressable>
          </Stack>
        ) : null}
      </Stack>
      <Divider />
      {isGroup && activeGroupCall !== undefined && !isInThisGroupCall ? (
        <Stack padding="sm">
          <GroupCallBanner
            testID="group-call-banner"
            title={t('chat.ongoingGroupCall')}
            subtitle={t('chat.ongoingGroupCallParticipants', { count: activeGroupCall.participantCount })}
            joinLabel={t('chat.joinCall')}
            disabled={isGroupRemoved}
            onJoin={() => {
              void callCtx
                ?.joinGroupCall(callConversationId, activeGroupCall.callId, activeGroupCall.callType)
                .catch(() => undefined);
            }}
          />
        </Stack>
      ) : null}
      <Stack testID="chat-messages" padding="md" gap="sm" grow>
        <ScrollView
          ref={scrollRef}
          testID="chat-scroll"
          scrollEventThrottle={64}
          onScroll={({ nativeEvent }) => {
            const distanceFromEnd =
              nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y;
            pinnedToNewestRef.current = distanceFromEnd <= PINNED_TO_NEWEST_SLOP;
          }}
          onContentSizeChange={scrollToNewestIfPinned}
          onLayout={scrollToNewestIfPinned}
        >
          <Stack gap="xs">
            {messages.length === 0 ? (
              <Text testID="chat-empty" tone="textSecondary">
                {t('chat.emptyState')}
              </Text>
            ) : (
              messages.map((msg) => {
                if (msg.systemEvent !== undefined) {
                  return (
                    <SystemEventRow
                      key={msg.messageId}
                      testID={`system-event-${msg.messageId}`}
                      text={formatSystemEvent(msg.systemEvent)}
                      time={formatShortTime(msg.sentAt)}
                    />
                  );
                }
                if (msg.callEvent !== undefined) {
                  return (
                    <CallEventBubble
                      key={msg.messageId}
                      testID={`call-event-${msg.callEvent.callId}`}
                      callEvent={msg.callEvent}
                      time={formatShortTime(msg.sentAt)}
                    />
                  );
                }
                const rowSenderName = isGroup ? resolveSenderName(msg.senderAccountId) : peerName;
                const row = (
                  <MessageListRow
                    key={msg.messageId}
                    testID={`message-row-${msg.messageId}`}
                    direction={msg.isOutgoing ? 'outgoing' : 'incoming'}
                    senderName={rowSenderName}
                    text={msg.body}
                    time={formatShortTime(msg.sentAt)}
                    receipt={msg.isOutgoing ? mapReceiptStatus(msg.receiptStatus) : undefined}
                    attachmentSlot={
                      msg.media !== undefined ? (
                        <MediaMessageCard
                          message={msg}
                          media={msg.media}
                          progress={snapshot.transferProgressByMessageId?.[msg.messageId]}
                          onDownload={handleDownloadMedia}
                          onCancel={handleCancelUpload}
                          onRetry={handleRetryMedia}
                          onOpenViewer={handleOpenViewer}
                          onSave={handleSaveMedia}
                        />
                      ) : undefined
                    }
                  />
                );
                if (isGroup && !msg.isOutgoing) {
                  return (
                    <Stack key={msg.messageId} gap="xxs">
                      <Text testID={`message-sender-${msg.messageId}`} variant="caption" tone="textSecondary">
                        {rowSenderName}
                      </Text>
                      {row}
                    </Stack>
                  );
                }
                return row;
              })
            )}
            {groupTypingLabel !== undefined ? (
              <Stack testID="chat-typing-indicator" direction="row" align="center" gap="xs">
                <TypingIndicator name={groupTypingNames.join(', ')} />
                <Text testID="chat-typing-label" variant="caption" tone="textSecondary">
                  {groupTypingLabel}
                </Text>
              </Stack>
            ) : !isGroup && isTyping ? (
              <TypingIndicator testID="chat-typing-indicator" name={peerName} />
            ) : null}
          </Stack>
        </ScrollView>
      </Stack>
      {sendError ? (
        <Stack padding="sm">
          <Text testID="chat-error" tone="danger" accessibilityRole="alert">
            {t('chat.sendError')}
          </Text>
        </Stack>
      ) : null}
      {mediaErrorKey !== null ? (
        <Stack padding="sm">
          <Text testID="chat-media-error" tone="danger" accessibilityRole="alert">
            {t(mediaErrorKey)}
          </Text>
        </Stack>
      ) : null}
      {isGroupRemoved ? (
        <>
          <Divider />
          <Stack testID="chat-removed-banner" tone="surfaceRaised" padding="md" align="center">
            <Text tone="textSecondary">{t('chat.groupRemovedBanner')}</Text>
          </Stack>
        </>
      ) : (
        <>
          <AttachmentPicker
            visible={pickerOpen}
            disabled={sending}
            onSelectMedia={(file) => void handleSelectMedia(file)}
            onStartVoice={() => setRecordingVoice(true)}
            onClose={() => setPickerOpen(false)}
          />
          {recordingVoice ? (
            <VoiceRecorder
              onSendVoice={(file) => void handleSelectMedia(file)}
              onCancel={() => setRecordingVoice(false)}
            />
          ) : null}
          <Divider />
          <Composer
            testID="chat-composer"
            value={draft}
            onChangeText={handleChangeText}
            onSend={() => void handleSend()}
            placeholder={t('chat.inputPlaceholder')}
            inputLabel={t('chat.inputLabel')}
            sendLabel={t('chat.sendLabel')}
            disabled={sending}
            leadingSlot={
              <Pressable
                testID="attachment-button"
                tone="plain"
                disabled={sending}
                accessibilityLabel={t('media.attachButton')}
                onPress={() => setPickerOpen((prev) => !prev)}
              >
                <Text variant="label" tone="accent">
                  {t('media.attachButton')}
                </Text>
              </Pressable>
            }
          />
        </>
      )}
      {activeViewer !== null ? (
        <MediaViewerModal
          kind={activeViewer.kind}
          fileName={activeViewer.fileName}
          mimeType={activeViewer.mimeType}
          bytes={activeViewer.bytes}
          onClose={() => setActiveViewer(null)}
          onSave={() => void saveBlobToDevice(activeViewer.bytes, activeViewer.mimeType, activeViewer.fileName)}
        />
      ) : null}
    </Stack>
  );
}
