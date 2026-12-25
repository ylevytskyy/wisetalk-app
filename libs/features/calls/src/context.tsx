import type {
  ActiveGroupCallState,
  CallEngine,
  CallMediaKind,
  CallSnapshot,
  CameraFacing,
} from '@wisetalk/client-calls';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type CallEngineLike = Pick<
  CallEngine,
  | 'subscribe'
  | 'getSnapshot'
  | 'startCall'
  | 'acceptCall'
  | 'declineCall'
  | 'cancelCall'
  | 'endCall'
  | 'toggleMute'
  | 'toggleSpeaker'
  | 'toggleCamera'
  | 'flipCamera'
  | 'upgradeToVideo'
  | 'reset'
> &
  Partial<Pick<CallEngine, 'startGroupCall' | 'joinGroupCall' | 'leaveGroupCall' | 'refreshActiveGroupCall'>>;

export type PeerNameResolver = (conversationId: string | null, peerAccountId: string | null) => string | undefined;
export type ParticipantNameResolver = (
  conversationId: string | null,
  accountId: string | null,
  deviceId: string | null,
) => string | undefined;

export interface CallContextValue {
  engine: CallEngineLike;
  snapshot: CallSnapshot;
  peerName: string | undefined;
  resolveParticipantName?: ParticipantNameResolver;
  startCall: (conversationId: string, callType: CallMediaKind) => Promise<void>;
  startGroupCall: (conversationId: string, callType: CallMediaKind) => Promise<void>;
  joinGroupCall: (conversationId: string, callId: string, callType: CallMediaKind) => Promise<void>;
  leaveGroupCall: () => Promise<void>;
  refreshActiveGroupCall: (conversationId: string) => Promise<ActiveGroupCallState | null>;
  acceptCall: () => Promise<void>;
  declineCall: () => Promise<void>;
  cancelCall: () => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => Promise<boolean>;
  toggleSpeaker: () => Promise<boolean>;
  toggleCamera: () => Promise<boolean>;
  flipCamera: () => Promise<CameraFacing>;
  upgradeToVideo: () => Promise<void>;
  reset: () => void;
}

const CallContext = createContext<CallContextValue | undefined>(undefined);

export interface CallProviderProps {
  engine: CallEngineLike;
  resolvePeerName?: PeerNameResolver;
  resolveParticipantName?: ParticipantNameResolver;
  children: ReactNode;
}

/**
 * Provides reactive `CallEngine` snapshot and actions to call overlays and chat screens.
 * Reads solely from `CallEngine` snapshot (never duplicates call state locally).
 */
export function CallProvider({
  engine,
  resolvePeerName,
  resolveParticipantName,
  children,
}: CallProviderProps) {
  const [snapshot, setSnapshot] = useState<CallSnapshot>(() => engine.getSnapshot());

  useEffect(() => {
    setSnapshot(engine.getSnapshot());
    return engine.subscribe((next) => {
      setSnapshot(next);
    });
  }, [engine]);

  const startCall = useCallback(
    (conversationId: string, callType: CallMediaKind) => engine.startCall(conversationId, callType),
    [engine],
  );
  const startGroupCall = useCallback(
    (conversationId: string, callType: CallMediaKind) =>
      engine.startGroupCall
        ? engine.startGroupCall(conversationId, callType)
        : engine.startCall(conversationId, callType),
    [engine],
  );
  const joinGroupCall = useCallback(
    (conversationId: string, callId: string, callType: CallMediaKind) =>
      engine.joinGroupCall ? engine.joinGroupCall(conversationId, callId, callType) : Promise.resolve(),
    [engine],
  );
  const leaveGroupCall = useCallback(
    () => (engine.leaveGroupCall ? engine.leaveGroupCall() : engine.endCall()),
    [engine],
  );
  const refreshActiveGroupCall = useCallback(
    (conversationId: string) =>
      engine.refreshActiveGroupCall ? engine.refreshActiveGroupCall(conversationId) : Promise.resolve(null),
    [engine],
  );
  const acceptCall = useCallback(() => engine.acceptCall(), [engine]);
  const declineCall = useCallback(() => engine.declineCall(), [engine]);
  const cancelCall = useCallback(() => engine.cancelCall(), [engine]);
  const endCall = useCallback(() => engine.endCall(), [engine]);
  const toggleMute = useCallback(() => engine.toggleMute(), [engine]);
  const toggleSpeaker = useCallback(() => engine.toggleSpeaker(), [engine]);
  const toggleCamera = useCallback(() => engine.toggleCamera(), [engine]);
  const flipCamera = useCallback(() => engine.flipCamera(), [engine]);
  const upgradeToVideo = useCallback(() => engine.upgradeToVideo(), [engine]);
  const reset = useCallback(() => engine.reset(), [engine]);

  const peerName = resolvePeerName?.(snapshot.conversationId, snapshot.peerAccountId);

  const value = useMemo<CallContextValue>(
    () => ({
      engine,
      snapshot,
      peerName,
      resolveParticipantName,
      startCall,
      startGroupCall,
      joinGroupCall,
      leaveGroupCall,
      refreshActiveGroupCall,
      acceptCall,
      declineCall,
      cancelCall,
      endCall,
      toggleMute,
      toggleSpeaker,
      toggleCamera,
      flipCamera,
      upgradeToVideo,
      reset,
    }),
    [
      engine,
      snapshot,
      peerName,
      resolveParticipantName,
      startCall,
      startGroupCall,
      joinGroupCall,
      leaveGroupCall,
      refreshActiveGroupCall,
      acceptCall,
      declineCall,
      cancelCall,
      endCall,
      toggleMute,
      toggleSpeaker,
      toggleCamera,
      flipCamera,
      upgradeToVideo,
      reset,
    ],
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

/** Returns the active call context. Throws if called outside `<CallProvider>`. */
export function useCall(): CallContextValue {
  const ctx = useContext(CallContext);
  if (ctx === undefined) {
    throw new Error('useCall must be used inside a <CallProvider>');
  }
  return ctx;
}

/** Optional variant for screens that may render without a `<CallProvider>` in isolated tests. */
export function useOptionalCall(): CallContextValue | undefined {
  return useContext(CallContext);
}
