import type { CallsApi, GetCallResponse, PushTokensApi } from '@wisetalk/client-api';
import type { CallEngine, CallSnapshot } from './call-engine';
import type { SystemCallMedia } from './livekit-adapter';

/**
 * Joins the phone's own call screen (CallKit on iOS, Core-Telecom on Android) and the call engine.
 * The system screen is drawn by `expo-callkit-telecom` from the push, often before any JavaScript
 * runs, so the bridge also picks up a call that was already reported or answered.
 */

export interface SystemCallsSubscription {
  remove(): void;
}

export type SystemCallEndedReason =
  | 'failed'
  | 'remoteEnded'
  | 'unanswered'
  | 'answeredElsewhere'
  | 'declinedElsewhere'
  | 'unknown';

export interface SystemCallSession {
  /** The id the phone uses for the call; ours is `incomingCallEvent.serverCallId`. */
  id: string;
  status: string;
  incomingCallEvent?: { serverCallId: string; hasVideo: boolean; metadata?: Record<string, unknown> };
}

/** The part of `expo-callkit-telecom` the app uses. */
export interface SystemCallsModule {
  getActiveCallSession(): Promise<SystemCallSession | null>;
  addIncomingCallReportedListener(listener: (event: { id: string }) => void): SystemCallsSubscription;
  addCallAnsweredListener(listener: (event: { id: string; requestId: string }) => void): SystemCallsSubscription;
  addCallEndedListener(listener: (event: { id: string; session: SystemCallSession }) => void): SystemCallsSubscription;
  addReportedCallEndedListener(
    listener: (event: { id: string; session: SystemCallSession; reason: SystemCallEndedReason }) => void,
  ): SystemCallsSubscription;
  addAudioSessionActivatedListener(listener: () => void): SystemCallsSubscription;
  addSetMutedActionListener(listener: (event: { id: string; isMuted: boolean }) => void): SystemCallsSubscription;
  answerCall(id: string): Promise<void>;
  fulfillIncomingCallConnected(requestId: string): Promise<void>;
  failIncomingCallConnected(id: string, requestId: string): Promise<void>;
  reportCallEnded(id: string, reason: SystemCallEndedReason): Promise<void>;
  setMuted(id: string, muted: boolean): Promise<void>;
}

export interface VoipBridgeDeps {
  systemCalls: SystemCallsModule;
  platform: 'ios' | 'android';
  engine: Pick<
    CallEngine,
    'getSnapshot' | 'subscribe' | 'acceptCall' | 'declineCall' | 'endCall' | 'toggleMute' | 'receiveCallFrame'
  >;
  callsApi: Pick<CallsApi, 'getCall' | 'declineCall'>;
  getAccessToken: () => Promise<string>;
  /** Settles once conversations and their keys are loaded: a call can not be answered before that. */
  ready: Promise<unknown>;
  /** How often a ringing call is checked with the server (default 3 s). */
  checkIntervalMs?: number;
  /** How long a call may ring here before it is closed as unanswered (default 60 s). */
  ringLimitMs?: number;
  /** How long to wait for the phone to confirm an answer or start its audio (default 5 s). */
  systemTimeoutMs?: number;
}

export interface VoipBridge {
  /** What the engine must do around media for a call the system screen shows; undefined for any other call. */
  mediaFor(callId: string): SystemCallMedia | undefined;
  dispose(): void;
}

interface TrackedCall {
  id: string;
  callId: string;
  conversationId: string;
  hasVideo: boolean;
  startedAtMs: number;
  prepared: Promise<boolean>;
  requestId?: string;
  answerRequested: boolean;
  answered: Gate;
  mediaConnected: boolean;
  fulfilled: boolean;
  muted: boolean;
  /** Pressed on the system screen before the app had taken the call. */
  muteWanted?: boolean;
  closed: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** A promise that is opened once, or given up on after a while. */
class Gate {
  private open!: (ok: boolean) => void;
  private readonly opened = new Promise<boolean>((resolve) => {
    this.open = resolve;
  });

  settle(ok: boolean): void {
    this.open(ok);
  }

  async wait(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const ok = await Promise.race([this.opened, timeout]);
    clearTimeout(timer);
    return ok;
  }
}

function endedReasonFor(snapshot: CallSnapshot): SystemCallEndedReason {
  if (snapshot.errorCode !== null) return 'failed';
  if (snapshot.endReason === 'missed') return 'unanswered';
  if (snapshot.endReason === 'declined') return 'declinedElsewhere';
  // Ended as completed without ever being connected here: another device took it.
  if (snapshot.endReason === 'completed' && snapshot.connectedAtMs === null) return 'answeredElsewhere';
  return 'remoteEnded';
}

function endedReasonForCall(call: GetCallResponse): SystemCallEndedReason {
  if (call.endReason === 'missed') return 'unanswered';
  if (call.endReason === 'declined') return 'declinedElsewhere';
  if (call.endReason === 'completed') return 'answeredElsewhere';
  return 'remoteEnded';
}

export function createVoipBridge(deps: VoipBridgeDeps): VoipBridge {
  const { systemCalls, engine } = deps;
  const checkIntervalMs = deps.checkIntervalMs ?? 3_000;
  const ringLimitMs = deps.ringLimitMs ?? 60_000;
  const systemTimeoutMs = deps.systemTimeoutMs ?? 5_000;
  const calls = new Map<string, TrackedCall>();
  let audioActivated = new Gate();
  let disposed = false;

  const ignore = () => undefined;
  const byCallId = (callId: string | null) => [...calls.values()].find((c) => c.callId === callId);
  const phaseOf = (callId: string) => {
    const snapshot = engine.getSnapshot();
    return snapshot.callId === callId ? snapshot.phase : null;
  };
  const isTakenHere = (callId: string) => {
    const phase = phaseOf(callId);
    return phase === 'connecting' || phase === 'active';
  };

  const forget = (call: TrackedCall) => {
    call.closed = true;
    clearTimeout(call.timer);
    call.answered.settle(false);
    calls.delete(call.id);
  };

  /** Stops the in-app ringing; a call that is already taken is left alone. */
  const stopRinging = (call: TrackedCall, reason: 'completed' | 'cancelled' | 'missed', isOver = false) => {
    if (phaseOf(call.callId) !== 'incoming_ringing') return;
    if (engine.getSnapshot().callKind === 'group' && !isOver) {
      // A group call goes on without us and can still be joined; declining it only stops the ringing.
      void engine.declineCall().catch(ignore);
      return;
    }
    engine.receiveCallFrame({ type: 'call.ended', callId: call.callId, conversationId: call.conversationId, reason });
  };

  const close = (call: TrackedCall, reason: SystemCallEndedReason, isOver = false) => {
    if (call.closed) return;
    forget(call);
    if (call.requestId !== undefined && !call.fulfilled) {
      void systemCalls.failIncomingCallConnected(call.id, call.requestId).catch(ignore);
    }
    void systemCalls.reportCallEnded(call.id, reason).catch(ignore);
    const endReason = reason === 'answeredElsewhere' ? 'completed' : reason === 'unanswered' ? 'missed' : 'cancelled';
    stopRinging(call, endReason, isOver);
  };

  const fulfil = async (call: TrackedCall) => {
    if (call.closed || call.fulfilled || !call.mediaConnected || call.requestId === undefined) return;
    call.fulfilled = true;
    await systemCalls.fulfillIncomingCallConnected(call.requestId).catch(ignore);
  };

  const requestAnswer = (call: TrackedCall) => {
    if (call.answerRequested || call.requestId !== undefined) return;
    call.answerRequested = true;
    systemCalls.answerCall(call.id).catch(() => call.answered.settle(false));
  };

  /** Asks the server whether the call still rings. False when it is over or could not be checked. */
  const check = async (call: TrackedCall): Promise<boolean> => {
    let state: GetCallResponse;
    try {
      state = await deps.callsApi.getCall(await deps.getAccessToken(), call.callId);
    } catch {
      return false;
    }
    if (call.closed || disposed) return false;
    if (state.state === 'ENDED') {
      close(call, endedReasonForCall(state), true);
      return false;
    }
    if (state.kind !== 'group' && state.state === 'ACTIVE' && !isTakenHere(call.callId)) {
      close(call, 'answeredElsewhere');
      return false;
    }
    if (phaseOf(call.callId) === null) {
      // The open connection did not bring this call: the push woke the app.
      engine.receiveCallFrame({
        type: 'call.invite',
        callId: call.callId,
        conversationId: call.conversationId,
        callerDeviceId: '',
        callerAccountId: '',
        callType: call.hasVideo ? 'video' : 'audio',
        ...(state.kind === undefined ? {} : { callKind: state.kind }),
        roomName: '',
        livekitUrl: '',
        livekitToken: '',
        mlsEpoch: state.mlsEpoch,
        expiresAtMs: 0,
      });
    }
    return true;
  };

  const watch = (call: TrackedCall) => {
    call.timer = setTimeout(() => {
      if (call.closed || disposed || isTakenHere(call.callId) || call.requestId !== undefined) return;
      if (Date.now() - call.startedAtMs >= ringLimitMs) {
        close(call, 'unanswered');
        return;
      }
      void check(call).then(() => {
        if (!call.closed && !disposed) watch(call);
      });
    }, checkIntervalMs);
  };

  const track = (session: SystemCallSession | null | undefined): TrackedCall | undefined => {
    const event = session?.incomingCallEvent;
    if (disposed || !session || !event?.serverCallId || session.status === 'ended') return undefined;
    const known = calls.get(session.id);
    if (known) return known;
    const conversationId = event.metadata?.['conversationId'];
    const call: TrackedCall = {
      id: session.id,
      callId: event.serverCallId,
      conversationId: typeof conversationId === 'string' ? conversationId : '',
      hasVideo: event.hasVideo,
      startedAtMs: Date.now(),
      prepared: Promise.resolve(false),
      answerRequested: false,
      answered: new Gate(),
      mediaConnected: false,
      fulfilled: false,
      muted: false,
      closed: false,
    };
    calls.set(call.id, call);
    if (isTakenHere(call.callId)) {
      // Answered in the app before the push arrived: the system screen only has to catch up.
      call.mediaConnected = phaseOf(call.callId) === 'active';
      call.prepared = Promise.resolve(true);
      requestAnswer(call);
      return call;
    }
    if (phaseOf(call.callId) === 'ended') {
      close(call, endedReasonFor(engine.getSnapshot()));
      return undefined;
    }
    call.prepared = check(call);
    watch(call);
    return call;
  };

  const find = async (id: string): Promise<TrackedCall | undefined> => {
    const known = calls.get(id);
    if (known) return known;
    const session = await systemCalls.getActiveCallSession().catch(() => null);
    return session?.id === id ? track(session) : undefined;
  };

  const onAnswered = async (event: { id: string; requestId: string }) => {
    const call = await find(event.id);
    if (disposed) return;
    if (!call) {
      void systemCalls.failIncomingCallConnected(event.id, event.requestId).catch(ignore);
      void systemCalls.reportCallEnded(event.id, 'failed').catch(ignore);
      return;
    }
    call.requestId = event.requestId;
    call.answered.settle(true);
    if (isTakenHere(call.callId)) {
      if (phaseOf(call.callId) === 'active') call.mediaConnected = true;
      await fulfil(call);
      return;
    }
    await deps.ready.catch(ignore);
    if (!(await call.prepared) && !call.closed) await check(call);
    if (call.closed || disposed) return;
    if (!isTakenHere(call.callId)) {
      if (phaseOf(call.callId) !== 'incoming_ringing') {
        close(call, 'failed');
        return;
      }
      await engine.acceptCall().catch(() => close(call, 'failed'));
    }
  };

  const onEnded = async (event: { id: string; session: SystemCallSession }) => {
    const callId = calls.get(event.id)?.callId ?? event.session?.incomingCallEvent?.serverCallId;
    const tracked = calls.get(event.id);
    if (tracked) forget(tracked);
    if (callId === undefined) return;
    const phase = phaseOf(callId);
    if (phase === 'incoming_ringing') {
      await engine.declineCall();
    } else if (phase === 'connecting' || phase === 'active') {
      await engine.endCall();
    } else if (phase === null) {
      // Declined before the app learned about the call. A group call goes on for the others.
      const token = await deps.getAccessToken();
      const state = await deps.callsApi.getCall(token, callId);
      if (state.kind !== 'group' && state.state !== 'ENDED') await deps.callsApi.declineCall(token, callId);
    }
  };

  const onReportedEnded = async (event: { id: string; reason: SystemCallEndedReason }) => {
    const call = calls.get(event.id);
    if (!call || call.closed) return;
    forget(call);
    if (isTakenHere(call.callId)) await engine.endCall();
    else stopRinging(call, event.reason === 'unanswered' ? 'missed' : 'cancelled');
  };

  const onMuted = async (event: { id: string; isMuted: boolean }) => {
    const call = calls.get(event.id);
    if (!call) return;
    call.muted = event.isMuted;
    if (!isTakenHere(call.callId)) {
      call.muteWanted = event.isMuted;
      return;
    }
    if (engine.getSnapshot().muted !== event.isMuted) await engine.toggleMute();
  };

  const onSnapshot = (snapshot: CallSnapshot): void => {
    const call = byCallId(snapshot.callId);
    if (!call) return;
    if (call.muteWanted !== undefined && isTakenHere(call.callId)) {
      const wanted = call.muteWanted;
      call.muteWanted = undefined;
      if (snapshot.muted !== wanted) {
        void engine.toggleMute().catch(ignore);
        return onSnapshot({ ...snapshot, muted: wanted });
      }
    }
    if (snapshot.phase === 'connecting') {
      requestAnswer(call);
    } else if (snapshot.phase === 'active') {
      requestAnswer(call);
      call.mediaConnected = true;
      void fulfil(call);
      if (call.muted !== snapshot.muted) {
        call.muted = snapshot.muted;
        void systemCalls.setMuted(call.id, snapshot.muted).catch(ignore);
      }
    } else if (snapshot.phase === 'ended') {
      close(call, endedReasonFor(snapshot));
    }
  };

  const subscriptions = [
    systemCalls.addIncomingCallReportedListener((event) => void find(event.id)),
    systemCalls.addCallAnsweredListener((event) => void onAnswered(event).catch(ignore)),
    systemCalls.addCallEndedListener((event) => void onEnded(event).catch(ignore)),
    systemCalls.addReportedCallEndedListener((event) => void onReportedEnded(event).catch(ignore)),
    systemCalls.addAudioSessionActivatedListener(() => audioActivated.settle(true)),
    systemCalls.addSetMutedActionListener((event) => void onMuted(event).catch(ignore)),
  ];
  const unsubscribe = engine.subscribe(onSnapshot);
  void systemCalls.getActiveCallSession().then(track, ignore);

  return {
    mediaFor(callId) {
      const call = byCallId(callId);
      if (!call) return undefined;
      return {
        managesAudio: deps.platform === 'ios',
        async activate() {
          // iOS starts the call's audio only after the answer is confirmed, and that needs the room connected.
          audioActivated = new Gate();
          call.mediaConnected = true;
          if (!(await call.answered.wait(systemTimeoutMs))) return false;
          await fulfil(call);
          return deps.platform !== 'ios' || (await audioActivated.wait(systemTimeoutMs));
        },
      };
    },

    dispose() {
      if (disposed) return;
      unsubscribe();
      for (const subscription of subscriptions) subscription.remove();
      for (const call of [...calls.values()]) close(call, 'remoteEnded');
      disposed = true;
    },
  };
}

/**
 * Ends the ringing of a cancelled call from a background data message (Android). Only the call the
 * message names is closed, and only while it still rings. Returns whether it was closed.
 */
export async function endCancelledCall(
  message: unknown,
  systemCalls: Pick<SystemCallsModule, 'getActiveCallSession' | 'reportCallEnded'>,
): Promise<boolean> {
  const data = (message as { data?: Record<string, unknown> | null } | null | undefined)?.data;
  if (data?.['type'] !== 'callEnded' || typeof data['callId'] !== 'string') return false;
  const session = await systemCalls.getActiveCallSession();
  if (session?.status !== 'ringing' || session.incomingCallEvent?.serverCallId !== data['callId']) return false;
  await systemCalls.reportCallEnded(session.id, 'remoteEnded');
  return true;
}

export interface PushTokenSource {
  registerVoIPPush(): void;
  getVoIPPushToken(): { token: string; type: 'APNS_VOIP' | 'FCM' } | null;
  addVoIPPushTokenUpdatedListener(
    listener: (event: { token?: string; type: 'APNS_VOIP' | 'FCM' }) => void,
  ): SystemCallsSubscription;
}

export interface PushTokenRegistrationDeps {
  source: PushTokenSource;
  api: Pick<PushTokensApi, 'registerPushToken'>;
  getAccessToken: () => Promise<string>;
  bundleId?: string;
  /** Waits before each new attempt; the last one repeats. */
  retryDelaysMs?: readonly number[];
}

/** Sends this device's call push token to the server now and after every change. Returns a stop function. */
export function registerVoipPushToken(deps: PushTokenRegistrationDeps): () => void {
  const delays = deps.retryDelaysMs ?? [5_000, 30_000, 120_000, 600_000];
  let current: string | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = async (token: string, type: 'APNS_VOIP' | 'FCM', attempt = 0): Promise<void> => {
    try {
      const accessToken = await deps.getAccessToken();
      if (stopped || current !== token) return;
      await deps.api.registerPushToken(accessToken, {
        platform: type === 'FCM' ? 'android' : 'ios',
        tokenKind: type === 'FCM' ? 'fcm' : 'apns_voip',
        token,
        ...(type === 'APNS_VOIP' && deps.bundleId !== undefined ? { bundleId: deps.bundleId } : {}),
      });
    } catch {
      if (stopped || current !== token) return;
      const delay = delays[Math.min(attempt, delays.length - 1)] ?? 0;
      timer = setTimeout(() => void send(token, type, attempt + 1), delay);
    }
  };

  const update = (token: string | undefined, type: 'APNS_VOIP' | 'FCM') => {
    if (stopped || !token || token === current) return;
    current = token;
    clearTimeout(timer);
    void send(token, type);
  };

  const subscription = deps.source.addVoIPPushTokenUpdatedListener((event) => update(event.token, event.type));
  try {
    deps.source.registerVoIPPush();
    const known = deps.source.getVoIPPushToken();
    if (known) update(known.token, known.type);
  } catch {
    // A build without the push service configured still works while the app is open.
  }

  return () => {
    stopped = true;
    clearTimeout(timer);
    subscription.remove();
  };
}
