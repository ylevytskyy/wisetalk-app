import { describe, expect, it, vi } from 'vitest';
import type { LiveKitAdapterEvents } from './livekit-adapter';
import {
  createWebLiveKitAdapter,
  IndexedExternalE2EEKeyProvider,
  type WebRoomLike,
} from './livekit-adapter.web';
import {
  createNativeLiveKitAdapter,
  type NativeKeyProviderLike,
  type NativeRoomLike,
} from './livekit-adapter.native';

type EventHandler = (...args: unknown[]) => void;

function createFakeRoom(): WebRoomLike & {
  emit: (event: string, ...args: unknown[]) => void;
  disconnected: boolean;
  e2eeEnabled: boolean;
  micEnabled: boolean;
  camEnabled: boolean;
} {
  const listeners = new Map<string, Set<EventHandler>>();
  const room = {
    disconnected: false,
    e2eeEnabled: false,
    micEnabled: false,
    camEnabled: false,
    remoteParticipants: new Map(),
    localParticipant: {
      setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
        room.micEnabled = enabled;
      }),
      setCameraEnabled: vi.fn(async (enabled: boolean) => {
        room.camEnabled = enabled;
      }),
      videoTrackPublications: new Map(),
    },
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => {
      room.disconnected = true;
    }),
    setE2EEEnabled: vi.fn(async (enabled: boolean) => {
      room.e2eeEnabled = enabled;
    }),
    on(event: string, handler: EventHandler) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler);
      return room;
    },
    off(event: string, handler: EventHandler) {
      listeners.get(event)?.delete(handler);
      return room;
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
  };
  return room;
}

describe('LiveKitAdapter (web)', () => {
  it('rejects any remote track with publication.isEncrypted === false, disconnects with E2EE_REQUIRED, and never exposes it', async () => {
    const fakeRoom = createFakeRoom();
    const keyProvider = new IndexedExternalE2EEKeyProvider();
    const adapter = createWebLiveKitAdapter({
      createRoom: () => fakeRoom,
      createKeyProvider: () => keyProvider,
    });

    const onRemoteTrack = vi.fn();
    const onE2eeViolation = vi.fn();
    const events: LiveKitAdapterEvents = { onRemoteTrack, onE2eeViolation };
    adapter.on(events);

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-token',
      keyHex: 'a'.repeat(64),
      callType: 'video',
    });

    const unencryptedTrack = { sid: 'tr-plain', kind: 'video' };
    fakeRoom.emit(
      'trackSubscribed',
      unencryptedTrack,
      { trackSid: 'tr-plain', kind: 'video', isEncrypted: false },
      { identity: 'dev-evil', isEncrypted: false },
    );

    await vi.waitFor(() => {
      expect(onE2eeViolation).toHaveBeenCalledWith('E2EE_REQUIRED');
    });
    expect(fakeRoom.disconnect).toHaveBeenCalled();
    expect(onRemoteTrack).not.toHaveBeenCalled();
  });

  it('rejects a remote track when participant.isEncrypted === false even if publication flag is missing', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = createWebLiveKitAdapter({
      createRoom: () => fakeRoom,
      createKeyProvider: () => new IndexedExternalE2EEKeyProvider(),
    });

    const onRemoteTrack = vi.fn();
    const onE2eeViolation = vi.fn();
    adapter.on({ onRemoteTrack, onE2eeViolation });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-token',
      keyHex: 'b'.repeat(64),
      callType: 'audio',
    });

    fakeRoom.emit(
      'trackSubscribed',
      { sid: 'tr-1', kind: 'audio' },
      { trackSid: 'tr-1', kind: 'audio', isEncrypted: true },
      { identity: 'dev-evil', isEncrypted: false },
    );

    await vi.waitFor(() => {
      expect(onE2eeViolation).toHaveBeenCalledWith('E2EE_REQUIRED');
    });
    expect(fakeRoom.disconnect).toHaveBeenCalled();
    expect(onRemoteTrack).not.toHaveBeenCalled();
  });

  it('exposes encrypted remote tracks when publication.isEncrypted === true and participant is encrypted', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = createWebLiveKitAdapter({
      createRoom: () => fakeRoom,
      createKeyProvider: () => new IndexedExternalE2EEKeyProvider(),
    });

    const onRemoteTrack = vi.fn();
    const onE2eeViolation = vi.fn();
    adapter.on({ onRemoteTrack, onE2eeViolation });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-token',
      keyHex: 'c'.repeat(64),
      callType: 'video',
    });

    const encryptedTrack = { sid: 'tr-enc', kind: 'video' };
    fakeRoom.emit(
      'trackSubscribed',
      encryptedTrack,
      { trackSid: 'tr-enc', kind: 'video', isEncrypted: true },
      { identity: 'dev-bob', isEncrypted: true },
    );

    expect(onE2eeViolation).not.toHaveBeenCalled();
    expect(onRemoteTrack).toHaveBeenCalledWith({
      participantIdentity: 'dev-bob',
      trackSid: 'tr-enc',
      kind: 'video',
      track: encryptedTrack,
    });
  });

  it('stages a key at a specific index via IndexedExternalE2EEKeyProvider and switches active key index on switchCallKey', async () => {
    const fakeRoom = createFakeRoom();
    const keyProvider = new IndexedExternalE2EEKeyProvider();
    const stagedSpy = vi.fn();
    keyProvider.on('setKey', (keyInfo) => {
      stagedSpy(keyInfo.keyIndex);
    });

    const adapter = createWebLiveKitAdapter({
      createRoom: () => fakeRoom,
      createKeyProvider: () => keyProvider,
    });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-token',
      keyHex: '1'.repeat(64),
      callType: 'audio',
    });

    await adapter.stageCallKey(1, '2'.repeat(64));
    expect(stagedSpy).toHaveBeenCalledWith(1);
    expect(keyProvider.getActiveKeyIndex()).toBe(0);

    await adapter.switchCallKey(1);
    expect(keyProvider.getActiveKeyIndex()).toBe(1);
  });

  it('does not trigger E2EE_REQUIRED on ParticipantConnected when the remote participant has zero trackPublications yet', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = createWebLiveKitAdapter({
      createRoom: () => fakeRoom,
      createKeyProvider: () => new IndexedExternalE2EEKeyProvider(),
    });

    const onParticipantConnected = vi.fn();
    const onE2eeViolation = vi.fn();
    adapter.on({ onParticipantConnected, onE2eeViolation });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-token',
      keyHex: 'a'.repeat(64),
      callType: 'video',
    });

    // Mirrors real livekit-client Participant.isEncrypted getter: false when trackPublications.size === 0.
    fakeRoom.emit('participantConnected', {
      identity: 'dev-bob',
      isEncrypted: false,
      trackPublications: new Map(),
    });

    expect(onE2eeViolation).not.toHaveBeenCalled();
    expect(fakeRoom.disconnect).not.toHaveBeenCalled();
    expect(onParticipantConnected).toHaveBeenCalledWith('dev-bob');
  });
});

describe('LiveKitAdapter (native)', () => {
  function createFakeNativeRoom() {
    const listeners = new Map<string, Set<EventHandler>>();
    const setKeyIndex1 = vi.fn();
    const setKeyIndex2 = vi.fn();
    const frameCryptors = new Map([
      ['audio', { setKeyIndex: setKeyIndex1 }],
      ['video', { setKeyIndex: setKeyIndex2 }],
    ]);
    const setSubscribed = vi.fn();
    const remotePub = {
      trackSid: 'remote-vid-1',
      kind: 'video' as const,
      isEncrypted: true,
      setSubscribed,
    };
    const remoteParticipant = {
      identity: 'dev-bob',
      isEncrypted: true,
      trackPublications: new Map([['remote-vid-1', remotePub]]),
    };

    const room: NativeRoomLike & {
      emit: (event: string, ...args: unknown[]) => void;
    } = {
      remoteParticipants: new Map([['dev-bob', remoteParticipant]]),
      localParticipant: {
        setMicrophoneEnabled: vi.fn(async () => undefined),
        setCameraEnabled: vi.fn(async () => undefined),
        videoTrackPublications: new Map(),
      },
      e2eeManager: {
        frameCryptors,
      },
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      setE2EEEnabled: vi.fn(async () => undefined),
      on(event, handler) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(handler);
        return room;
      },
      off(event, handler) {
        listeners.get(event)?.delete(handler);
        return room;
      },
      emit(event, ...args) {
        for (const fn of listeners.get(event) ?? []) {
          fn(...args);
        }
      },
    };
    return { room, setKeyIndex1, setKeyIndex2, setSubscribed };
  }

  it('default wiring: registers WebRTC globals, uses the React Native E2EE manager with a shared-key RNKeyProvider, and starts the audio session before connecting', async () => {
    const { room } = createFakeNativeRoom();
    const order: string[] = [];
    room.connect = vi.fn(async () => {
      order.push('connect');
    });
    class FakeKeyProvider {
      constructor(readonly options: Record<string, unknown>) {}
      setKey = vi.fn(async () => undefined);
      setSharedKey = vi.fn(async () => undefined);
    }
    class FakeE2EEManager {
      constructor(readonly keyProvider: FakeKeyProvider) {}
    }
    let roomOptions: { e2ee?: { e2eeManager?: unknown; keyProvider?: unknown } } | undefined;
    const Room = vi.fn(function (options: typeof roomOptions) {
      order.push('room');
      roomOptions = options;
      return room;
    });
    const audioSession = {
      startAudioSession: vi.fn(async () => {
        order.push('audio');
      }),
      stopAudioSession: vi.fn(async () => undefined),
    };
    const adapter = createNativeLiveKitAdapter({
      loadModules: async () => ({
        Room: Room as unknown as new (options: Record<string, unknown>) => NativeRoomLike,
        RNKeyProvider: FakeKeyProvider,
        RNE2EEManager: FakeE2EEManager,
        registerGlobals: () => {
          order.push('globals');
        },
        AudioSession: audioSession,
      }),
    });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'd'.repeat(64),
      callType: 'audio',
    });

    expect(order).toEqual(['globals', 'room', 'audio', 'connect']);
    const manager = roomOptions?.e2ee?.e2eeManager;
    expect(manager).toBeInstanceOf(FakeE2EEManager);
    const keyProvider = (manager as FakeE2EEManager).keyProvider;
    expect(keyProvider).toBeInstanceOf(FakeKeyProvider);
    expect(keyProvider.options).toMatchObject({ sharedKey: true });
    expect(keyProvider.setSharedKey).toHaveBeenCalledWith('d'.repeat(64), 0);

    await adapter.disconnect();
    expect(audioSession.stopAudioSession).toHaveBeenCalled();
  });

  it('leaves the audio session to the system for a call it shows, and starts the microphone only after it is active', async () => {
    const connectWith = async (activated: boolean, managesAudio: boolean) => {
      const { room } = createFakeNativeRoom();
      const order: string[] = [];
      room.connect = vi.fn(async () => void order.push('connect'));
      room.localParticipant.setMicrophoneEnabled = vi.fn(async () => void order.push('microphone'));
      const adapter = createNativeLiveKitAdapter({
        createRoom: () => room,
        createKeyProvider: () => ({ setKey: vi.fn(async () => undefined) }),
        audioSession: {
          startAudioSession: async () => void order.push('own audio'),
          stopAudioSession: async () => void order.push('own audio stopped'),
        },
      });
      await adapter.connect({
        url: 'ws://127.0.0.1:4105',
        token: 'jwt-native',
        keyHex: 'd'.repeat(64),
        callType: 'audio',
        systemCall: {
          managesAudio,
          activate: async () => {
            order.push('activate');
            return activated;
          },
        },
      });
      await adapter.disconnect();
      return order;
    };
    expect(await connectWith(true, true)).toEqual(['connect', 'activate', 'microphone']);
    expect(await connectWith(false, true)).toEqual(['connect', 'activate', 'own audio', 'microphone', 'own audio stopped']);
    expect(await connectWith(true, false)).toEqual(['own audio', 'connect', 'activate', 'microphone', 'own audio stopped']);
  });

  it.each(['modules', 'key', 'e2ee', 'audio', 'room'])(
    'does not start the microphone when the call is hung up while waiting for: %s',
    async (step) => {
      const { room } = createFakeNativeRoom();
      let go: () => void = () => undefined;
      let reached = false;
      const waitAt = (name: string) => async () => {
        if (name !== step) return;
        reached = true;
        await new Promise<void>((resolve) => (go = resolve));
      };
      room.setE2EEEnabled = vi.fn(waitAt('e2ee'));
      room.connect = vi.fn(waitAt('room'));
      const release = vi.fn();
      const stopAudioSession = vi.fn(async () => undefined);
      const adapter = createNativeLiveKitAdapter({
        loadModules: async () => {
          await waitAt('modules')();
          return {
            Room: function () {
              return room;
            } as unknown as new (options: Record<string, unknown>) => NativeRoomLike,
            RNKeyProvider: function () {
              return { setKey: waitAt('key') };
            } as never,
            RNE2EEManager: function () {
              return {};
            } as never,
            registerGlobals: () => undefined,
            AudioSession: { startAudioSession: waitAt('audio'), stopAudioSession } as never,
            manageAudioSession: () => release,
          };
        },
      });
      const connecting = adapter.connect({
        url: 'ws://127.0.0.1:4105',
        token: 'jwt-native',
        keyHex: 'd'.repeat(64),
        callType: 'video',
      });
      await vi.waitFor(() => expect(reached).toBe(true));
      await adapter.disconnect();
      go();
      await connecting;
      expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
      expect(room.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
      if (step === 'room') expect(room.disconnect).toHaveBeenCalledTimes(2);
      else expect(room.connect).not.toHaveBeenCalled();
      if (step === 'audio') expect(stopAudioSession).toHaveBeenCalled();
    },
  );

  it('does not start the microphone when the user muted while the call was connecting', async () => {
    const { room } = createFakeNativeRoom();
    let muted = false;
    room.connect = vi.fn(async () => void (muted = true));
    const adapter = createNativeLiveKitAdapter({
      createRoom: () => room,
      createKeyProvider: () => ({ setKey: vi.fn(async () => undefined) }),
    });
    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'd'.repeat(64),
      callType: 'audio',
      isMuted: () => muted,
    });
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it('does not start the microphone when the call is hung up while the system starts its audio', async () => {
    const { room } = createFakeNativeRoom();
    let activate: (ok: boolean) => void = () => undefined;
    const adapter = createNativeLiveKitAdapter({
      createRoom: () => room,
      createKeyProvider: () => ({ setKey: vi.fn(async () => undefined) }),
    });
    const connecting = adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'd'.repeat(64),
      callType: 'audio',
      systemCall: { managesAudio: true, activate: () => new Promise((resolve) => (activate = resolve)) },
    });
    await vi.waitFor(() => expect(room.connect).toHaveBeenCalled());
    await adapter.disconnect();
    activate(true);
    await connecting;
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it('default wiring: new frame cryptors use the active call key index (initial index, then each switchCallKey)', async () => {
    const { room } = createFakeNativeRoom();
    class FakeKeyProvider {
      constructor(readonly options: Record<string, unknown>) {}
      setKey = vi.fn(async () => undefined);
      setSharedKey = vi.fn(async () => undefined);
      // Mirrors RNKeyProvider: setSharedKey never updates the index RNE2EEManager reads for new cryptors.
      getLatestKeyIndex(_participantId: string): number {
        return 0;
      }
    }
    class FakeE2EEManager {
      constructor(readonly keyProvider: FakeKeyProvider) {}
    }
    let manager: FakeE2EEManager | undefined;
    const adapter = createNativeLiveKitAdapter({
      loadModules: async () => ({
        Room: function (options: { e2ee: { e2eeManager: FakeE2EEManager } }) {
          manager = options.e2ee.e2eeManager;
          return room;
        } as unknown as new (options: Record<string, unknown>) => NativeRoomLike,
        RNKeyProvider: FakeKeyProvider,
        RNE2EEManager: FakeE2EEManager,
        registerGlobals: () => undefined,
      }),
    });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'e'.repeat(64),
      callType: 'audio',
      keyIndex: 5,
    });
    expect(manager?.keyProvider.getLatestKeyIndex('dev-bob')).toBe(5);

    await adapter.stageCallKey(6, 'f'.repeat(64));
    expect(manager?.keyProvider.getLatestKeyIndex('dev-bob')).toBe(5);
    await adapter.switchCallKey(6);
    expect(manager?.keyProvider.getLatestKeyIndex('dev-bob')).toBe(6);
  });

  it('rejects unencrypted remote tracks on native and disconnects with E2EE_REQUIRED', async () => {
    const { room } = createFakeNativeRoom();
    const keyProvider: NativeKeyProviderLike = {
      setKey: vi.fn(async () => undefined),
      setSharedKey: vi.fn(async () => undefined),
    };
    const adapter = createNativeLiveKitAdapter({
      createRoom: () => room,
      createKeyProvider: () => keyProvider,
    });

    const onRemoteTrack = vi.fn();
    const onE2eeViolation = vi.fn();
    adapter.on({ onRemoteTrack, onE2eeViolation });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'd'.repeat(64),
      callType: 'audio',
    });

    room.emit(
      'trackSubscribed',
      { sid: 'tr-plain-rn', kind: 'audio' },
      { trackSid: 'tr-plain-rn', kind: 'audio', isEncrypted: false },
      { identity: 'dev-evil', isEncrypted: true },
    );

    await vi.waitFor(() => {
      expect(onE2eeViolation).toHaveBeenCalledWith('E2EE_REQUIRED');
    });
    expect(room.disconnect).toHaveBeenCalled();
    expect(onRemoteTrack).not.toHaveBeenCalled();
  });

  it('stages key at index and switches all RN frameCryptors via switchCallKey, plus resubscribes late-join tracks', async () => {
    const { room, setKeyIndex1, setKeyIndex2, setSubscribed } = createFakeNativeRoom();
    const keyProvider: NativeKeyProviderLike = {
      setKey: vi.fn(async () => undefined),
      setSharedKey: vi.fn(async () => undefined),
    };
    const adapter = createNativeLiveKitAdapter({
      createRoom: () => room,
      createKeyProvider: () => keyProvider,
    });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'e'.repeat(64),
      callType: 'video',
    });

    // Late-join resubscribe helper runs on connect when remote publications exist
    expect(setSubscribed).toHaveBeenCalledWith(false);
    expect(setSubscribed).toHaveBeenCalledWith(true);

    await adapter.stageCallKey(1, 'f'.repeat(64));
    expect(keyProvider.setSharedKey).toHaveBeenCalledWith('f'.repeat(64), 1);

    await adapter.switchCallKey(1);
    expect(setKeyIndex1).toHaveBeenCalledWith(1);
    expect(setKeyIndex2).toHaveBeenCalledWith(1);
  });

  it('does not trigger E2EE_REQUIRED on native ParticipantConnected when the remote participant has zero trackPublications yet', async () => {
    const { room } = createFakeNativeRoom();
    const keyProvider: NativeKeyProviderLike = {
      setKey: vi.fn(async () => undefined),
      setSharedKey: vi.fn(async () => undefined),
    };
    const adapter = createNativeLiveKitAdapter({
      createRoom: () => room,
      createKeyProvider: () => keyProvider,
    });

    const onParticipantConnected = vi.fn();
    const onE2eeViolation = vi.fn();
    adapter.on({ onParticipantConnected, onE2eeViolation });

    await adapter.connect({
      url: 'ws://127.0.0.1:4105',
      token: 'jwt-native',
      keyHex: 'e'.repeat(64),
      callType: 'video',
    });

    room.emit('participantConnected', {
      identity: 'dev-bob',
      isEncrypted: false,
      trackPublications: new Map(),
    });

    expect(onE2eeViolation).not.toHaveBeenCalled();
    expect(room.disconnect).not.toHaveBeenCalled();
    expect(onParticipantConnected).toHaveBeenCalledWith('dev-bob');
  });
});
