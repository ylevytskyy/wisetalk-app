import type { CachedMediaEntry, StoredConversation, StoredMediaAttachment, StoredMessage } from '@wisetalk/client-store';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';

import { MediaTooLargeError, type MediaDraft } from '../media/preprocess';
import { createFakeChatEngine, type FakeChatEngine } from '../test-support/fake-chat-engine';
import { renderWithChat } from '../test-support/render';
import { AttachmentPicker } from './AttachmentPicker';
import { ChatScreen } from './ChatScreen';
import { MediaViewerModal } from './MediaViewerModal';
import type { PickedMediaFile, VoiceRecorderAdapter } from './media-adapters';
import { VoiceRecorder } from './VoiceRecorder';

interface MediaFakeChatEngine extends FakeChatEngine {
  mediaCalls: {
    sendMedia: Array<{ conversationId: string; draft: MediaDraft }>;
    retryMediaUpload: string[];
    cancelMediaUpload: string[];
    downloadMedia: string[];
    getCachedMedia: string[];
  };
}

const CONV_BOB: StoredConversation = {
  conversationId: 'conv-bob',
  groupId: 'conv-bob',
  peerAccountId: 'acc-bob',
  peerDeviceId: 'dev-bob',
  peerDisplayName: '+380501112233',
  lastMessageAt: 1_700_000_200_000,
  unreadCount: 0,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_200_000,
};

function makeMediaMessage(
  messageId: string,
  overrides: Partial<StoredMediaAttachment>,
  msgOverrides: Partial<StoredMessage> = {},
): StoredMessage {
  return {
    messageId,
    conversationId: 'conv-bob',
    senderAccountId: msgOverrides.isOutgoing ? 'acc-me' : 'acc-bob',
    senderDeviceId: msgOverrides.isOutgoing ? 'dev-me' : 'dev-bob',
    body: '',
    sentAt: 1_700_000_100_000,
    receivedAt: 1_700_000_100_500,
    receiptStatus: 'delivered',
    isOutgoing: false,
    ...msgOverrides,
    media: {
      mediaKind: 'image',
      blobId: `blob-${messageId}`,
      mimeType: 'image/jpeg',
      fileName: 'photo.jpg',
      byteSize: 2048,
      ciphertextSize: 2100,
      chunkSize: 65536,
      blobKeyBase64: 'AAAA',
      saltBase64: 'BBBB',
      ciphertextSha256Hex: 'a'.repeat(64),
      transferState: 'ready',
      ...overrides,
    },
  };
}

function createMediaFakeEngine(
  initialMessages: StoredMessage[] = [],
  options: {
    cache?: Record<string, CachedMediaEntry>;
    progress?: Record<string, number>;
    sendMediaError?: Error;
    downloadMediaError?: Error;
  } = {},
): MediaFakeChatEngine {
  const mediaCalls: MediaFakeChatEngine['mediaCalls'] = {
    sendMedia: [],
    retryMediaUpload: [],
    cancelMediaUpload: [],
    downloadMedia: [],
    getCachedMedia: [],
  };

  const base = createFakeChatEngine(
    {
      conversations: [CONV_BOB],
      messagesByConversation: { 'conv-bob': initialMessages },
      transferProgressByMessageId: options.progress ?? {},
    },
    {
      sendMedia: async (conversationId, draft) => {
        mediaCalls.sendMedia.push({ conversationId, draft });
        if (options.sendMediaError) throw options.sendMediaError;
        return makeMediaMessage('m-sent', {
          mediaKind: draft.mediaKind,
          fileName: draft.fileName,
          mimeType: draft.mimeType,
          byteSize: draft.bytes.byteLength,
          transferState: 'ready',
        }, { isOutgoing: true });
      },
      retryMediaUpload: async (messageId) => {
        mediaCalls.retryMediaUpload.push(messageId);
      },
      cancelMediaUpload: async (messageId) => {
        mediaCalls.cancelMediaUpload.push(messageId);
      },
      downloadMedia: async (messageId) => {
        mediaCalls.downloadMedia.push(messageId);
        if (options.downloadMediaError) throw options.downloadMediaError;
      },
      getCachedMedia: async (blobId) => {
        mediaCalls.getCachedMedia.push(blobId);
        return options.cache?.[blobId] ?? null;
      },
    },
  );

  return Object.assign(base, { mediaCalls });
}

describe('AttachmentPicker', () => {
  it('renders image, video, voice, and file actions and dispatches picked media', async () => {
    const picked: PickedMediaFile = {
      mediaKind: 'image',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'image/jpeg',
      fileName: 'pic.jpg',
    };
    const onSelectMedia = jest.fn();
    const onStartVoice = jest.fn();
    const onClose = jest.fn();

    await renderWithChat(
      <AttachmentPicker
        visible
        onSelectMedia={onSelectMedia}
        onStartVoice={onStartVoice}
        onClose={onClose}
        pickMediaFn={async () => picked}
      />,
      createMediaFakeEngine(),
      'en',
    );

    fireEvent.press(screen.getByTestId('attach-option-image'));
    await waitFor(() => expect(onSelectMedia).toHaveBeenCalledWith(picked));

    fireEvent.press(screen.getByTestId('attach-option-voice'));
    expect(onStartVoice).toHaveBeenCalledTimes(1);
  });
});

describe('VoiceRecorder', () => {
  it('records, stops, and sends a voice note via recorder adapter', async () => {
    const recorded: PickedMediaFile = {
      mediaKind: 'voice',
      bytes: new Uint8Array([10, 20, 30]),
      mimeType: 'audio/webm',
      fileName: 'voice.webm',
      durationMs: 2500,
      waveform: [0.3, 0.7, 0.5],
    };
    const cancelSpy = jest.fn(async () => undefined);
    const recorder: VoiceRecorderAdapter = {
      start: async (onAmp) => {
        onAmp?.(0.6);
        return {
          stop: async () => {
            // A real recorder needs a moment to hand over the file.
            await new Promise((resolve) => setTimeout(resolve, 20));
            return recorded;
          },
          cancel: cancelSpy,
        };
      },
    };
    const onSend = jest.fn();
    const onCancel = jest.fn();

    await renderWithChat(
      <VoiceRecorder recorder={recorder} onSendVoice={onSend} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );

    expect(await screen.findByTestId('voice-recorder-stop')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('voice-recorder-stop'));

    // Send appears at once but stays disabled until the file is there.
    await waitFor(() => expect(screen.getByTestId('voice-recorder-send')).toBeEnabled());
    fireEvent.press(screen.getByTestId('voice-recorder-send'));
    expect(onSend).toHaveBeenCalledWith(recorded);
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it('cancels active recording cleanly', async () => {
    const cancelSpy = jest.fn(async () => undefined);
    const recorder: VoiceRecorderAdapter = {
      start: async () => ({
        stop: async () => null,
        cancel: cancelSpy,
      }),
    };
    const onSend = jest.fn();
    const onCancel = jest.fn();

    await renderWithChat(
      <VoiceRecorder recorder={recorder} onSendVoice={onSend} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );

    expect(await screen.findByTestId('voice-recorder-cancel')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('voice-recorder-cancel'));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  /** A recorder that starts only when told to, like a browser that asks for the microphone first. */
  function slowRecorder() {
    const file: PickedMediaFile = {
      mediaKind: 'voice',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/webm',
      fileName: 'voice.webm',
    };
    const handle = { stop: jest.fn(async () => file), cancel: jest.fn(async () => undefined) };
    let started: (value: typeof handle) => void = () => undefined;
    let refused: (reason: Error) => void = () => undefined;
    const start = jest.fn(
      () =>
        new Promise<typeof handle>((resolve, reject) => {
          started = resolve;
          refused = reject;
        }),
    );
    return {
      adapter: { start } satisfies VoiceRecorderAdapter,
      file,
      handle,
      start,
      ready: () => act(async () => started(handle)),
      refuse: () => act(async () => refused(new Error('no microphone'))),
    };
  }

  it('ends the recording when Stop is pressed before the recorder has started', async () => {
    const recorder = slowRecorder();
    const onCancel = jest.fn();
    await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );

    fireEvent.press(await screen.findByTestId('voice-recorder-stop'));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));

    await recorder.ready();
    expect(recorder.handle.cancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes once when the recorder cannot start after an early Stop', async () => {
    const recorder = slowRecorder();
    const onCancel = jest.fn();
    await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );

    fireEvent.press(await screen.findByTestId('voice-recorder-stop'));
    await recorder.refuse();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes when the recorder cannot start', async () => {
    const recorder = slowRecorder();
    const onCancel = jest.fn();
    await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );

    await recorder.refuse();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels a recorder that starts after the screen is left', async () => {
    const recorder = slowRecorder();
    const { unmount } = await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={jest.fn()} />,
      createMediaFakeEngine(),
      'en',
    );

    await act(async () => unmount());
    await recorder.ready();
    expect(recorder.handle.cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels a running recording when the screen is left', async () => {
    const recorder = slowRecorder();
    const { unmount } = await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={jest.fn()} />,
      createMediaFakeEngine(),
      'en',
    );
    await recorder.ready();
    expect(recorder.handle.cancel).not.toHaveBeenCalled();

    await act(async () => unmount());
    expect(recorder.handle.cancel).toHaveBeenCalledTimes(1);
  });

  it('keeps one recording while the screen around it draws again', async () => {
    const recorder = slowRecorder();
    const onSend = jest.fn();
    let redraw: () => void = () => undefined;
    // Passes a new onCancel on every draw, as ChatScreen does.
    function Host() {
      const [, setCount] = useState(0);
      redraw = () => setCount((count) => count + 1);
      return <VoiceRecorder recorder={recorder.adapter} onSendVoice={onSend} onCancel={() => undefined} />;
    }
    await renderWithChat(<Host />, createMediaFakeEngine(), 'en');
    await recorder.ready();

    await act(async () => redraw());
    expect(recorder.start).toHaveBeenCalledTimes(1);
    expect(recorder.handle.cancel).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('voice-recorder-stop'));
    await waitFor(() => expect(screen.getByTestId('voice-recorder-send')).toBeEnabled());
    await act(async () => redraw());
    expect(recorder.start).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('voice-recorder-send'));
    expect(onSend).toHaveBeenCalledWith(recorder.file);
  });

  it('keeps the recording when Stop is pressed twice', async () => {
    const recorder = slowRecorder();
    const onCancel = jest.fn();
    await renderWithChat(
      <VoiceRecorder recorder={recorder.adapter} onSendVoice={jest.fn()} onCancel={onCancel} />,
      createMediaFakeEngine(),
      'en',
    );
    await recorder.ready();

    const stop = screen.getByTestId('voice-recorder-stop');
    // Both presses land before the bar draws again.
    await act(async () => {
      void fireEvent.press(stop);
      void fireEvent.press(stop);
    });
    await waitFor(() => expect(screen.getByTestId('voice-recorder-send')).toBeEnabled());
    expect(recorder.handle.stop).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('MediaViewerModal', () => {
  it('displays media, saves, and revokes blob URL immediately on close/unmount', async () => {
    const createUrl = jest.fn(() => 'blob:mock-viewer-url');
    const revokeUrl = jest.fn();
    const onSave = jest.fn();
    const onClose = jest.fn();

    const { unmount } = await renderWithChat(
      <MediaViewerModal
        kind="image"
        fileName="view.jpg"
        mimeType="image/jpeg"
        bytes={new Uint8Array([0xff, 0xd8, 0xff, 0xd9])}
        onClose={onClose}
        onSave={onSave}
        createObjectUrl={createUrl}
        revokeObjectUrl={revokeUrl}
      />,
      createMediaFakeEngine(),
      'en',
    );

    expect(screen.getByTestId('media-viewer-modal')).toBeOnTheScreen();
    expect(createUrl).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('media-save-btn'));
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('media-viewer-close'));
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:mock-viewer-url');
  });
});

describe('ChatScreen media integration', () => {
  it('renders media bubbles and wires download, cancel, retry, and viewer open', async () => {
    const imgMsg = makeMediaMessage('m-img', {
      mediaKind: 'image',
      fileName: 'sunset.jpg',
      transferState: 'ready',
    });
    const vidMsg = makeMediaMessage('m-vid', {
      mediaKind: 'video',
      fileName: 'clip.mp4',
      byteSize: 8 * 1024 * 1024,
      transferState: 'pending_download',
    });
    const upMsg = makeMediaMessage(
      'm-up',
      {
        mediaKind: 'file',
        fileName: 'report.pdf',
        transferState: 'uploading',
      },
      { isOutgoing: true, receiptStatus: 'sending' },
    );
    const failOutMsg = makeMediaMessage(
      'm-fail-out',
      {
        mediaKind: 'file',
        fileName: 'retry.zip',
        transferState: 'failed',
      },
      { isOutgoing: true, receiptStatus: 'sending' },
    );

    const engine = createMediaFakeEngine([imgMsg, vidMsg, upMsg, failOutMsg], {
      progress: { 'm-up': 0.5 },
      cache: {
        'blob-m-img': { mimeType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
      },
    });

    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    await waitFor(() => expect(engine.mediaCalls.getCachedMedia).toContain('blob-m-img'));

    expect(screen.getByTestId('attachment-button')).toBeOnTheScreen();
    expect(screen.getByTestId('media-attachment-m-img')).toBeOnTheScreen();
    expect(screen.getByTestId('media-attachment-m-vid')).toBeOnTheScreen();
    expect(screen.getByTestId('media-attachment-m-up')).toBeOnTheScreen();
    expect(screen.getByTestId('media-attachment-m-fail-out')).toBeOnTheScreen();

    // Tap-to-download on pending_download video
    fireEvent.press(screen.getByTestId('media-download-btn'));
    await waitFor(() => expect(engine.mediaCalls.downloadMedia).toEqual(['m-vid']));

    // Cancel on uploading file
    fireEvent.press(screen.getByTestId('media-cancel-btn'));
    await waitFor(() => expect(engine.mediaCalls.cancelMediaUpload).toEqual(['m-up']));

    // Retry on failed outgoing file
    fireEvent.press(screen.getByTestId('media-retry-btn'));
    await waitFor(() => expect(engine.mediaCalls.retryMediaUpload).toEqual(['m-fail-out']));

    // Open viewer on ready image
    fireEvent.press(screen.getByTestId('media-open-btn'));
    expect(await screen.findByTestId('media-viewer-modal')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('media-viewer-close'));
    await waitFor(() => expect(screen.queryByTestId('media-viewer-modal')).toBeNull());
  });

  it('displays localized media error when download fails with MediaTooLargeError / error codes', async () => {
    const vidMsg = makeMediaMessage('m-err', {
      mediaKind: 'video',
      fileName: 'big.mp4',
      transferState: 'pending_download',
    });
    const engine = createMediaFakeEngine([vidMsg], {
      downloadMediaError: new MediaTooLargeError('video', 200_000_000, 100_000_000),
    });

    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    fireEvent.press(screen.getByTestId('media-download-btn'));

    expect(await screen.findByTestId('chat-media-error')).toHaveTextContent('File is too large to send.');
  });
});
