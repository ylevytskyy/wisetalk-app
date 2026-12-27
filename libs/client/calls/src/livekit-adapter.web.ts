import {
  createKeyMaterialFromString,
  ExternalE2EEKeyProvider,
  KeyProviderEvent,
  Room,
  RoomEvent,
} from 'livekit-client';
import type {
  CallMediaKind,
  CameraFacing,
  LiveKitAdapter,
  LiveKitAdapterEvents,
  LiveKitConnectParams,
} from './livekit-adapter';

interface WebPublicationLike {
  trackSid?: string;
  kind?: string;
  isEncrypted?: boolean;
  track?: unknown;
}

interface WebParticipantLike {
  identity: string;
  isEncrypted?: boolean;
  trackPublications?: Map<string, unknown>;
}

interface WebLocalParticipantLike {
  setMicrophoneEnabled(enabled: boolean): Promise<unknown>;
  setCameraEnabled(enabled: boolean, options?: Record<string, unknown>): Promise<unknown>;
  videoTrackPublications?: Map<string, { track?: unknown }>;
}

export interface WebRoomLike {
  remoteParticipants: Map<string, WebParticipantLike>;
  localParticipant: WebLocalParticipantLike;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  setE2EEEnabled(enabled: boolean): Promise<void>;
  on(event: string, handler: (...args: unknown[]) => void): unknown;
  off(event: string, handler: (...args: unknown[]) => void): unknown;
}

export interface WebLiveKitAdapterDeps {
  /** URL of the copied `livekit-client.e2ee.worker.mjs` (default `/livekit-client.e2ee.worker.mjs`). */
  workerUrl?: string;
  createWorker?: () => Worker;
  createRoom?: (keyProvider: IndexedExternalE2EEKeyProvider) => WebRoomLike;
  createKeyProvider?: () => IndexedExternalE2EEKeyProvider;
}

const DEFAULT_WORKER_URL = '/livekit-client.e2ee.worker.mjs';

/**
 * Subclasses LiveKit's `ExternalE2EEKeyProvider` with `keyringSize: 256` to support true
 * stage-then-switch key rotation (M0 SB §4, ADR 0012, ADR 0014): `stageKeyAtIndex` installs
 * the receiver key at `index` with `updateCurrentKeyIndex = false` (without switching the local
 * sender), and `switchToKeyIndex` activates that staged key for senders.
 */
export class IndexedExternalE2EEKeyProvider extends ExternalE2EEKeyProvider {
  private readonly stagedKeys = new Map<number, CryptoKey>();
  private activeKeyIndex = 0;

  constructor() {
    super({ keyringSize: 256 });
  }

  async stageKeyAtIndex(index: number, keyHex: string): Promise<void> {
    const material = await createKeyMaterialFromString(keyHex);
    this.stagedKeys.set(index, material);
    // Emit SetKey with updateCurrentKeyIndex=false so receivers can decrypt `index`
    // while our local sender continues encrypting with `this.activeKeyIndex`.
    this.emit(KeyProviderEvent.SetKey, { key: material, keyIndex: index }, false);
  }

  async switchToKeyIndex(index: number): Promise<void> {
    const material = this.stagedKeys.get(index);
    if (!material) {
      throw new Error(`client-calls: no staged key at index ${index}`);
    }
    this.activeKeyIndex = index;
    this.onSetEncryptionKey(material, undefined, index);
  }

  override getLatestManuallySetKeyIndex(): number {
    return this.activeKeyIndex;
  }

  getActiveKeyIndex(): number {
    return this.activeKeyIndex;
  }
}

function normalizeKind(kind: unknown): CallMediaKind {
  return kind === 'video' ? 'video' : 'audio';
}

function isEncryptedRemote(
  publication: WebPublicationLike | undefined,
  participant: WebParticipantLike | undefined,
): boolean {
  if (!publication || publication.isEncrypted !== true) return false;
  if (participant && participant.isEncrypted === false) return false;
  return true;
}

export function createWebLiveKitAdapter(deps: WebLiveKitAdapterDeps = {}): LiveKitAdapter {
  let room: WebRoomLike | null = null;
  let keyProvider: IndexedExternalE2EEKeyProvider | null = null;
  let handlers: LiveKitAdapterEvents = {};
  let facing: CameraFacing = 'front';
  let cameraEnabled = false;
  let violationTriggered = false;

  const triggerViolation = async () => {
    if (violationTriggered) return;
    violationTriggered = true;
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
    const pub = publication as WebPublicationLike | undefined;
    const part = participant as WebParticipantLike | undefined;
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
    const pub = publication as WebPublicationLike | undefined;
    const part = participant as WebParticipantLike | undefined;
    if (pub?.isEncrypted === false || part?.isEncrypted === false) {
      void triggerViolation();
    }
  };

  const handleTrackUnsubscribed = (
    _track: unknown,
    publication: unknown,
    participant: unknown,
  ) => {
    const pub = publication as WebPublicationLike | undefined;
    const part = participant as WebParticipantLike | undefined;
    handlers.onRemoteTrackRemoved?.({
      participantIdentity: part?.identity ?? '',
      trackSid: pub?.trackSid ?? '',
      kind: normalizeKind(pub?.kind),
    });
  };

  const handleParticipantConnected = (participant: unknown) => {
    const part = participant as WebParticipantLike | undefined;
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
    const part = participant as WebParticipantLike | undefined;
    if (part?.identity) {
      handlers.onParticipantDisconnected?.(part.identity);
    }
  };

  const handleDisconnected = (reason?: unknown) => {
    handlers.onDisconnected?.(typeof reason === 'string' ? reason : undefined);
  };

  const handleActiveSpeakersChanged = (speakers: unknown) => {
    if (!Array.isArray(speakers)) return;
    const ids = speakers
      .map((s) => (s as WebParticipantLike | undefined)?.identity)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    handlers.onActiveSpeakersChanged?.(ids);
  };

  const handleTrackMuted = (publication: unknown, participant: unknown) => {
    const pub = publication as WebPublicationLike | undefined;
    const part = participant as WebParticipantLike | undefined;
    if (part?.identity) {
      handlers.onTrackMutedChanged?.({
        participantIdentity: part.identity,
        kind: normalizeKind(pub?.kind),
        muted: true,
      });
    }
  };

  const handleTrackUnmuted = (publication: unknown, participant: unknown) => {
    const pub = publication as WebPublicationLike | undefined;
    const part = participant as WebParticipantLike | undefined;
    if (part?.identity) {
      handlers.onTrackMutedChanged?.({
        participantIdentity: part.identity,
        kind: normalizeKind(pub?.kind),
        muted: false,
      });
    }
  };

  function emitLocalVideoTrack(r: WebRoomLike): void {
    const pubs = r.localParticipant.videoTrackPublications;
    if (!pubs) return;
    for (const pub of pubs.values()) {
      if (pub?.track !== undefined) {
        handlers.onLocalTrack?.({ kind: 'video', track: pub.track });
        return;
      }
    }
  }

  function bindRoom(r: WebRoomLike): void {
    r.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    r.on(RoomEvent.TrackPublished, handleTrackPublished);
    r.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    r.on(RoomEvent.ParticipantConnected, handleParticipantConnected);
    r.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    r.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakersChanged);
    r.on(RoomEvent.TrackMuted, handleTrackMuted);
    r.on(RoomEvent.TrackUnmuted, handleTrackUnmuted);
    r.on(RoomEvent.Disconnected, handleDisconnected);
  }

  function unbindRoom(r: WebRoomLike): void {
    r.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    r.off(RoomEvent.TrackPublished, handleTrackPublished);
    r.off(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    r.off(RoomEvent.ParticipantConnected, handleParticipantConnected);
    r.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    r.off(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakersChanged);
    r.off(RoomEvent.TrackMuted, handleTrackMuted);
    r.off(RoomEvent.TrackUnmuted, handleTrackUnmuted);
    r.off(RoomEvent.Disconnected, handleDisconnected);
  }

  return {
    async connect(params: LiveKitConnectParams) {
      violationTriggered = false;
      const kp = deps.createKeyProvider?.() ?? new IndexedExternalE2EEKeyProvider();
      keyProvider = kp;
      const initialIndex = params.keyIndex ?? 0;

      const r =
        deps.createRoom?.(kp) ??
        (new Room({
          e2ee: {
            keyProvider: kp,
            worker:
              deps.createWorker?.() ??
              new Worker(deps.workerUrl ?? DEFAULT_WORKER_URL, { type: 'module' }),
          },
        }) as unknown as WebRoomLike);

      room = r;
      bindRoom(r);

      /** Hung up meanwhile: leave the room again, and never reach the microphone. */
      const isHungUp = async () => {
        if (room === r) return false;
        await r.disconnect();
        return true;
      };
      await r.setE2EEEnabled(true);
      await kp.stageKeyAtIndex(initialIndex, params.keyHex);
      await kp.switchToKeyIndex(initialIndex);
      if (await isHungUp()) return;
      await r.connect(params.url, params.token);
      if (await isHungUp()) return;
      if (!params.isMuted?.()) await r.localParticipant.setMicrophoneEnabled(true);
      if (await isHungUp()) return;
      cameraEnabled = params.callType === 'video';
      if (cameraEnabled) {
        await r.localParticipant.setCameraEnabled(true, {
          facingMode: facing === 'front' ? 'user' : 'environment',
        });
        emitLocalVideoTrack(r);
      }
    },

    async disconnect() {
      const r = room;
      room = null;
      if (r) {
        unbindRoom(r);
        await r.disconnect();
      }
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
      if (enabled) emitLocalVideoTrack(room);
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

    async setSpeakerEnabled(_enabled) {
      // Web audio output routing is managed by the browser / OS audio device selector.
    },

    async stageCallKey(index, keyHex) {
      if (!keyProvider) throw new Error('client-calls: adapter not connected');
      await keyProvider.stageKeyAtIndex(index, keyHex);
    },

    async switchCallKey(index) {
      if (!keyProvider) throw new Error('client-calls: adapter not connected');
      await keyProvider.switchToKeyIndex(index);
    },

    on(nextHandlers) {
      handlers = nextHandlers;
      return () => {
        if (handlers === nextHandlers) handlers = {};
      };
    },
  };
}

export function createLiveKitAdapter(deps: WebLiveKitAdapterDeps = {}): LiveKitAdapter {
  return createWebLiveKitAdapter(deps);
}
