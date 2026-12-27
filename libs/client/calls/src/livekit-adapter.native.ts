import type {
  CallMediaKind,
  CameraFacing,
  LiveKitAdapter,
  LiveKitAdapterEvents,
  LiveKitConnectParams,
} from './livekit-adapter';

export interface NativeFrameCryptorLike {
  setKeyIndex(index: number): void;
}

export interface NativeTrackPublicationLike {
  trackSid?: string;
  kind?: string;
  isEncrypted?: boolean;
  setSubscribed?: (subscribed: boolean) => void;
}

export interface NativeParticipantLike {
  identity: string;
  isEncrypted?: boolean;
  trackPublications?: Map<string, NativeTrackPublicationLike>;
}

export interface NativeRoomLike {
  remoteParticipants: Map<string, NativeParticipantLike>;
  localParticipant: {
    setMicrophoneEnabled(enabled: boolean): Promise<unknown>;
    setCameraEnabled(enabled: boolean, options?: Record<string, unknown>): Promise<unknown>;
    videoTrackPublications?: Map<string, { track?: unknown }>;
  };
  e2eeManager?: {
    frameCryptors?: Map<string, NativeFrameCryptorLike>;
  };
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  setE2EEEnabled(enabled: boolean): Promise<void>;
  on(event: string, handler: (...args: unknown[]) => void): unknown;
  off(event: string, handler: (...args: unknown[]) => void): unknown;
}

export interface NativeKeyProviderLike {
  setKey(key: string): Promise<void>;
  setSharedKey?(key: string, keyIndex?: number): Promise<void>;
  /** RNKeyProvider: the key index RNE2EEManager gives each new frame cryptor. */
  getLatestKeyIndex?(participantId: string): number;
}

export interface NativeAudioSessionLike {
  startAudioSession?: () => Promise<void>;
  stopAudioSession?: () => Promise<void>;
  selectAudioOutput?: (output: string) => Promise<void>;
}

/** The parts of `livekit-client` and `@livekit/react-native` the native adapter needs. */
export interface NativeLiveKitModules {
  Room: new (options: Record<string, unknown>) => NativeRoomLike;
  RNKeyProvider: new (options: { sharedKey?: boolean; keyringSize?: number }) => NativeKeyProviderLike;
  RNE2EEManager: new (keyProvider: never) => unknown;
  /** Installs the WebRTC globals (RTCPeerConnection, …) livekit-client needs on React Native. */
  registerGlobals: () => void;
  AudioSession?: NativeAudioSessionLike;
  /** Lets LiveKit set up the iOS audio session itself until the returned function is called. */
  manageAudioSession?: () => () => void;
}

export interface NativeLiveKitAdapterDeps {
  createRoom?: (keyProvider: NativeKeyProviderLike) => NativeRoomLike;
  createKeyProvider?: () => NativeKeyProviderLike;
  audioSession?: NativeAudioSessionLike;
  manageAudioSession?: () => () => void;
  loadModules?: () => Promise<NativeLiveKitModules>;
}

let webrtcGlobalsRegistered = false;

async function loadDefaultNativeModules(): Promise<NativeLiveKitModules> {
  // Dynamic import keeps root tsc/vitest free of native RN binaries while Metro bundles it in apps/mobile.
  const lkReactNativeModuleName = '@livekit/react-native';
  const lkClientModuleName = 'livekit-client';
  const lkRn = (await import(/* @vite-ignore */ lkReactNativeModuleName)) as {
    registerGlobals: (options: { autoConfigureAudioSession: boolean }) => void;
    setupIOSAudioManagement: () => () => void;
    RNKeyProvider: NativeLiveKitModules['RNKeyProvider'];
    RNE2EEManager: NativeLiveKitModules['RNE2EEManager'];
    AudioSession: NativeAudioSessionLike;
  };
  const lkClient = (await import(/* @vite-ignore */ lkClientModuleName)) as {
    Room: NativeLiveKitModules['Room'];
  };
  return {
    Room: lkClient.Room,
    RNKeyProvider: lkRn.RNKeyProvider,
    RNE2EEManager: lkRn.RNE2EEManager,
    // CallKit owns the audio session of a call it shows, so LiveKit handles it only per call (below).
    registerGlobals: () => {
      if (webrtcGlobalsRegistered) return;
      lkRn.registerGlobals({ autoConfigureAudioSession: false });
      webrtcGlobalsRegistered = true;
    },
    manageAudioSession: () => lkRn.setupIOSAudioManagement(),
    AudioSession: lkRn.AudioSession,
  };
}

function normalizeKind(kind: unknown): CallMediaKind {
  return kind === 'video' ? 'video' : 'audio';
}

function isEncryptedRemote(
  publication: NativeTrackPublicationLike | undefined,
  participant: NativeParticipantLike | undefined,
): boolean {
  if (!publication || publication.isEncrypted !== true) return false;
  if (participant && participant.isEncrypted === false) return false;
  return true;
}

/**
 * M0 SB §4 late-join helper: on React Native, late joiners decode 0 video frames until the
 * remote track publication is resubscribed after the frame cryptor attaches.
 */
export function resubscribeRemoteTracks(room: NativeRoomLike): void {
  for (const participant of room.remoteParticipants.values()) {
    if (!participant.trackPublications) continue;
    for (const pub of participant.trackPublications.values()) {
      if (pub.isEncrypted === true && typeof pub.setSubscribed === 'function') {
        pub.setSubscribed(false);
        pub.setSubscribed(true);
      }
    }
  }
}

export function createNativeLiveKitAdapter(deps: NativeLiveKitAdapterDeps = {}): LiveKitAdapter {
  let room: NativeRoomLike | null = null;
  let keyProvider: NativeKeyProviderLike | null = null;
  let handlers: LiveKitAdapterEvents = {};
  let facing: CameraFacing = 'front';
  let cameraEnabled = false;
  let violationTriggered = false;
  let audioSession: NativeAudioSessionLike | undefined = deps.audioSession;
  let manageAudioSession = deps.manageAudioSession;
  let releaseAudioSession: (() => void) | undefined;
  let ownsAudioSession = false;
  let activeKeyIndex = 0;

  /** Moves on with every connect and disconnect, so a connect that was hung up meanwhile knows to stop. */
  let generation = 0;

  const stopOwnAudioSession = async () => {
    if (ownsAudioSession) await audioSession?.stopAudioSession?.();
    ownsAudioSession = false;
    releaseAudioSession?.();
    releaseAudioSession = undefined;
  };

  const startOwnAudioSession = async () => {
    ownsAudioSession = true;
    releaseAudioSession = manageAudioSession?.();
    await audioSession?.startAudioSession?.();
  };

  const triggerViolation = async () => {
    if (violationTriggered) return;
    violationTriggered = true;
    generation += 1;
    const activeRoom = room;
    room = null;
    if (activeRoom) {
      try {
        await activeRoom.disconnect();
      } catch {
        // Ignore disconnect errors while enforcing E2EE_REQUIRED.
      }
    }
    handlers.onE2eeViolation?.('E2EE_REQUIRED');
  };

  const handleTrackSubscribed = (
    track: unknown,
    publication: unknown,
    participant: unknown,
  ) => {
    const pub = publication as NativeTrackPublicationLike | undefined;
    const part = participant as NativeParticipantLike | undefined;
    if (!isEncryptedRemote(pub, part)) {
      void triggerViolation();
      return;
    }
    handlers.onRemoteTrack?.({
      participantIdentity: part?.identity ?? '',
      trackSid: pub?.trackSid ?? '',
      kind: normalizeKind(pub?.kind),
      track,
    });
  };

  const handleTrackPublished = (publication: unknown, participant: unknown) => {
    const pub = publication as NativeTrackPublicationLike | undefined;
    const part = participant as NativeParticipantLike | undefined;
    if (pub?.isEncrypted === false || part?.isEncrypted === false) {
      void triggerViolation();
    }
  };

  const handleTrackUnsubscribed = (
    _track: unknown,
    publication: unknown,
    participant: unknown,
  ) => {
    const pub = publication as NativeTrackPublicationLike | undefined;
    const part = participant as NativeParticipantLike | undefined;
    handlers.onRemoteTrackRemoved?.({
      participantIdentity: part?.identity ?? '',
      trackSid: pub?.trackSid ?? '',
      kind: normalizeKind(pub?.kind),
    });
  };

  const handleParticipantConnected = (participant: unknown) => {
    const part = participant as NativeParticipantLike | undefined;
    // LiveKit's Participant.isEncrypted getter returns false whenever trackPublications.size === 0;
    // only treat it as an unencrypted participant if tracks are already present (or unmodeled).
    const hasTracks = part?.trackPublications === undefined || part.trackPublications.size > 0;
    if (part?.isEncrypted === false && hasTracks) {
      void triggerViolation();
      return;
    }
    if (part?.identity) {
      handlers.onParticipantConnected?.(part.identity);
    }
  };

  const handleParticipantDisconnected = (participant: unknown) => {
    const part = participant as NativeParticipantLike | undefined;
    if (part?.identity) {
      handlers.onParticipantDisconnected?.(part.identity);
    }
  };

  const handleDisconnected = (reason?: unknown) => {
    handlers.onDisconnected?.(typeof reason === 'string' ? reason : undefined);
  };

  function bindRoom(r: NativeRoomLike): void {
    r.on('trackSubscribed', handleTrackSubscribed);
    r.on('trackPublished', handleTrackPublished);
    r.on('trackUnsubscribed', handleTrackUnsubscribed);
    r.on('participantConnected', handleParticipantConnected);
    r.on('participantDisconnected', handleParticipantDisconnected);
    r.on('disconnected', handleDisconnected);
  }

  function unbindRoom(r: NativeRoomLike): void {
    r.off('trackSubscribed', handleTrackSubscribed);
    r.off('trackPublished', handleTrackPublished);
    r.off('trackUnsubscribed', handleTrackUnsubscribed);
    r.off('participantConnected', handleParticipantConnected);
    r.off('participantDisconnected', handleParticipantDisconnected);
    r.off('disconnected', handleDisconnected);
  }

  async function resolveNativeDeps(): Promise<{
    kp: NativeKeyProviderLike;
    r: NativeRoomLike;
  }> {
    if (deps.createKeyProvider && deps.createRoom) {
      const kp = deps.createKeyProvider();
      return { kp, r: deps.createRoom(kp) };
    }
    const modules = await (deps.loadModules ?? loadDefaultNativeModules)();
    modules.registerGlobals();
    audioSession = deps.audioSession ?? modules.AudioSession;
    manageAudioSession = deps.manageAudioSession ?? modules.manageAudioSession;
    // livekit-client's own E2EEManager needs browser insertable streams and throws
    // DeviceUnsupportedError on React Native; the RN SDK's manager uses native frame cryptors.
    const kp = deps.createKeyProvider?.() ?? new modules.RNKeyProvider({ sharedKey: true, keyringSize: 256 });
    // RNKeyProvider.setSharedKey never moves the index RNE2EEManager reads for each new frame
    // cryptor (always 0), so tracks created after connect or after a key switch would use the
    // wrong key. Serve the adapter's active index instead.
    kp.getLatestKeyIndex = () => activeKeyIndex;
    const r =
      deps.createRoom?.(kp) ??
      new modules.Room({ e2ee: { e2eeManager: new modules.RNE2EEManager(kp as never) } });
    return { kp, r };
  }

  return {
    async connect(params: LiveKitConnectParams) {
      violationTriggered = false;
      generation += 1;
      const own = generation;
      const { kp, r } = await resolveNativeDeps();
      if (own !== generation) return;
      /** Hung up meanwhile: undo what started after the hang-up, and never reach the microphone. */
      const isHungUp = async () => {
        if (own === generation) return false;
        unbindRoom(r);
        await r.disconnect();
        await stopOwnAudioSession();
        return true;
      };
      keyProvider = kp;
      room = r;

      const initialIndex = params.keyIndex ?? 0;
      activeKeyIndex = initialIndex;
      if (typeof kp.setSharedKey === 'function') {
        await kp.setSharedKey(params.keyHex, initialIndex);
      } else {
        await kp.setKey(params.keyHex);
      }

      if (await isHungUp()) return;

      bindRoom(r);
      await r.setE2EEEnabled(true);
      if (await isHungUp()) return;
      const systemManagesAudio = params.systemCall?.managesAudio === true;
      if (!systemManagesAudio) await startOwnAudioSession();
      if (await isHungUp()) return;
      await r.connect(params.url, params.token);
      if (await isHungUp()) return;
      if (params.systemCall) {
        const activated = await params.systemCall.activate();
        if (await isHungUp()) return;
        if (!activated && systemManagesAudio) await startOwnAudioSession();
        if (await isHungUp()) return;
      }
      if (!params.isMuted?.()) await r.localParticipant.setMicrophoneEnabled(true);
      if (await isHungUp()) return;
      cameraEnabled = params.callType === 'video';
      if (cameraEnabled) {
        await r.localParticipant.setCameraEnabled(true, {
          facingMode: facing === 'front' ? 'user' : 'environment',
        });
      }

      // M0 SB §4: trigger late-join resubscribe for any already-published remote tracks.
      resubscribeRemoteTracks(r);
    },

    async disconnect() {
      generation += 1;
      const r = room;
      room = null;
      if (r) {
        unbindRoom(r);
        await r.disconnect();
      }
      await stopOwnAudioSession();
      cameraEnabled = false;
    },

    async setMicrophoneEnabled(enabled) {
      if (!room) return;
      await room.localParticipant.setMicrophoneEnabled(enabled);
    },

    async setCameraEnabled(enabled, nextFacing) {
      if (nextFacing) facing = nextFacing;
      cameraEnabled = enabled;
      if (!room) return;
      await room.localParticipant.setCameraEnabled(
        enabled,
        enabled ? { facingMode: facing === 'front' ? 'user' : 'environment' } : undefined,
      );
    },

    async flipCamera() {
      facing = facing === 'front' ? 'back' : 'front';
      if (room && cameraEnabled) {
        await room.localParticipant.setCameraEnabled(true, {
          facingMode: facing === 'front' ? 'user' : 'environment',
        });
      }
      return facing;
    },

    async setSpeakerEnabled(enabled) {
      await audioSession?.selectAudioOutput?.(enabled ? 'speaker' : 'earpiece');
    },

    async stageCallKey(index, keyHex) {
      if (!keyProvider) throw new Error('client-calls: adapter not connected');
      if (typeof keyProvider.setSharedKey === 'function') {
        await keyProvider.setSharedKey(keyHex, index);
      } else {
        await keyProvider.setKey(keyHex);
      }
    },

    async switchCallKey(index) {
      if (!room) throw new Error('client-calls: adapter not connected');
      activeKeyIndex = index;
      const cryptors = room.e2eeManager?.frameCryptors;
      if (cryptors) {
        for (const cryptor of cryptors.values()) {
          cryptor.setKeyIndex(index);
        }
      }
    },

    on(nextHandlers) {
      handlers = nextHandlers;
      return () => {
        if (handlers === nextHandlers) handlers = {};
      };
    },
  };
}

export function createLiveKitAdapter(deps: NativeLiveKitAdapterDeps = {}): LiveKitAdapter {
  return createNativeLiveKitAdapter(deps);
}
