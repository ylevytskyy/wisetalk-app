/**
 * Platform files are picked by the bundler (`livekit-adapter.native.ts`, `livekit-adapter.web.ts`);
 * this file holds the shared contract and fallback used where neither applies.
 * Platform files must only `import type` from this file to avoid self-import cycles in Metro.
 */

export type CallMediaKind = 'audio' | 'video';
export type CameraFacing = 'front' | 'back';

export interface LiveKitConnectParams {
  url: string;
  token: string;
  /** 64-char lowercase hex string derived from MLS exporter via `wt-crypto-core`. */
  keyHex: string;
  callType: CallMediaKind;
  keyIndex?: number;
  /** Asked when the microphone is about to start: the user can mute while the call is connecting. */
  isMuted?: () => boolean;
  /** Set when the phone's own call screen shows this call (native only). */
  systemCall?: SystemCallMedia;
}

export interface SystemCallMedia {
  /** The system starts and stops the audio session itself (CallKit). */
  managesAudio: boolean;
  /** Call once the room is connected and before the microphone starts. False when the system did not take the call. */
  activate(): Promise<boolean>;
}

export interface RemoteTrackInfo {
  participantIdentity: string;
  trackSid: string;
  kind: CallMediaKind;
  track: unknown;
}

export interface LocalTrackInfo {
  kind: CallMediaKind;
  track: unknown;
}

export interface LiveKitAdapterEvents {
  onRemoteTrack?: (info: RemoteTrackInfo) => void;
  onRemoteTrackRemoved?: (info: { participantIdentity: string; trackSid: string; kind: CallMediaKind }) => void;
  onLocalTrack?: (info: LocalTrackInfo) => void;
  onParticipantConnected?: (identity: string) => void;
  onParticipantDisconnected?: (identity: string) => void;
  onActiveSpeakersChanged?: (identities: string[]) => void;
  onTrackMutedChanged?: (info: { participantIdentity: string; kind: CallMediaKind; muted: boolean }) => void;
  onDisconnected?: (reason?: string) => void;
  onE2eeViolation?: (code: 'E2EE_REQUIRED') => void;
}

export interface LiveKitAdapter {
  connect(params: LiveKitConnectParams): Promise<void>;
  disconnect(): Promise<void>;
  setMicrophoneEnabled(enabled: boolean): Promise<void>;
  setCameraEnabled(enabled: boolean, facing?: CameraFacing): Promise<void>;
  flipCamera(): Promise<CameraFacing>;
  setSpeakerEnabled(enabled: boolean): Promise<void>;
  /** Stage a rotated media key at `index` before switching senders (M8 rotation seam). */
  stageCallKey(index: number, keyHex: string): Promise<void>;
  /** Switch active sender encryption to a previously staged `index` (M8 rotation seam). */
  switchCallKey(index: number): Promise<void>;
  on(handlers: LiveKitAdapterEvents): () => void;
}

export function createLiveKitAdapter(): LiveKitAdapter {
  throw new Error('client-calls: no platform LiveKitAdapter (expected .web or .native)');
}
