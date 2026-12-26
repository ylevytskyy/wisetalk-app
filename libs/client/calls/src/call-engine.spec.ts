import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallsApiError, type CallsApi } from '@wisetalk/client-api';
import type { CallFrameListener, CallServerFrame } from '@wisetalk/client-realtime';
import { CallEngine, type CallEventRecord } from './call-engine';
import type { CameraFacing, LiveKitAdapter, LiveKitAdapterEvents } from './livekit-adapter';

function createFakeRealtime() {
  const listeners = new Set<CallFrameListener>();
  return {
    listeners,
    addCallListener(fn: CallFrameListener) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    emit(frame: CallServerFrame) {
      for (const fn of [...listeners]) {
        fn(frame);
      }
    },
  };
}

function createFakeAdapter(): LiveKitAdapter & {
  handlers: LiveKitAdapterEvents;
  connectCalls: Array<{ url: string; token: string; keyHex: string; callType: 'audio' | 'video' }>;
  disconnected: boolean;
  micEnabled: boolean;
  cameraEnabled: boolean;
  speakerEnabled: boolean;
  facing: CameraFacing;
} {
  const adapter = {
    handlers: {} as LiveKitAdapterEvents,
    connectCalls: [] as Array<{
      url: string;
      token: string;
      keyHex: string;
      callType: 'audio' | 'video';
    }>,
    disconnected: false,
    micEnabled: true,
    cameraEnabled: false,
    speakerEnabled: false,
    facing: 'front' as CameraFacing,
    connect: vi.fn(async (params) => {
      adapter.connectCalls.push({
        url: params.url,
        token: params.token,
        keyHex: params.keyHex,
        callType: params.callType,
      });
      adapter.cameraEnabled = params.callType === 'video';
      adapter.micEnabled = true;
    }),
    disconnect: vi.fn(async () => {
      adapter.disconnected = true;
    }),
    setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
      adapter.micEnabled = enabled;
    }),
    setCameraEnabled: vi.fn(async (enabled: boolean) => {
      adapter.cameraEnabled = enabled;
    }),
    flipCamera: vi.fn(async () => {
      adapter.facing = adapter.facing === 'front' ? 'back' : 'front';
      return adapter.facing;
    }),
    setSpeakerEnabled: vi.fn(async (enabled: boolean) => {
      adapter.speakerEnabled = enabled;
    }),
    stageCallKey: vi.fn(async () => undefined),
    switchCallKey: vi.fn(async () => undefined),
    on(handlers: LiveKitAdapterEvents) {
      adapter.handlers = handlers;
      return () => {
        adapter.handlers = {};
      };
    },
  };
  return adapter;
}

function createMockCallsApi(): CallsApi {
  return {
    startCall: vi.fn(async () => ({
      callId: 'call-1',
      roomName: 'wt-call-call-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-caller-jwt',
      expiresAtMs: 50_000,
      state: 'RINGING',
    })),
    markRinging: vi.fn(async () => undefined),
    acceptCall: vi.fn(async () => ({
      callId: 'call-in-1',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-callee-jwt',
      mlsEpoch: 5,
    })),
    declineCall: vi.fn(async () => undefined),
    cancelCall: vi.fn(async () => undefined),
    endCall: vi.fn(async () => undefined),
    heartbeatCall: vi.fn(async () => undefined),
    getCall: vi.fn(async () => ({
      callId: 'call-1',
      conversationId: 'conv-1',
      callType: 'audio',
      state: 'RINGING',
      mlsEpoch: 5,
      startedAtMs: 1000,
    })),
  };
}

describe('CallEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not enter the room when the call is hung up while the answer is on its way', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    let answer: () => void = () => undefined;
    vi.mocked(callsApi.acceptCall).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({ callId: 'call-in-1', roomName: 'r', livekitUrl: 'ws://lk', livekitToken: 't', mlsEpoch: 5 });
        }),
    );
    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => adapter,
    });
    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'r',
      livekitUrl: 'ws://lk',
      livekitToken: 't',
      mlsEpoch: 5,
      expiresAtMs: 50_000,
    });
    // The hang-up request is the slower one: the answer comes back first.
    const hangUps: Array<() => void> = [];
    vi.mocked(callsApi.endCall).mockImplementation(() => new Promise((resolve) => hangUps.push(resolve)));
    const accepting = engine.acceptCall();
    await vi.waitFor(() => expect(callsApi.acceptCall).toHaveBeenCalled());
    const ending = engine.endCall();
    answer();
    // One request for the hang-up, one because the answer reached the server too.
    await vi.waitFor(() => expect(callsApi.endCall).toHaveBeenCalledTimes(2));
    for (const done of hangUps) done();
    await Promise.all([accepting, ending]);
    expect(adapter.connect).not.toHaveBeenCalled();
    expect(callsApi.endCall).toHaveBeenLastCalledWith('tok-bob', 'call-in-1');
    expect(engine.getSnapshot().phase).toBe('ended');
  });

  it('stays muted when the user mutes while the call is connecting', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    let muteAtStart: boolean | undefined;
    let connected: () => void = () => undefined;
    vi.mocked(adapter.connect).mockImplementation(async (params) => {
      await new Promise<void>((resolve) => (connected = resolve));
      muteAtStart = params.isMuted?.();
    });
    const engine = new CallEngine({
      callsApi: createMockCallsApi(),
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => adapter,
    });
    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'r',
      livekitUrl: 'ws://lk',
      livekitToken: 't',
      mlsEpoch: 5,
      expiresAtMs: 50_000,
    });
    const accepting = engine.acceptCall();
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalled());
    await engine.toggleMute();
    connected();
    await accepting;
    expect(muteAtStart).toBe(true);
    expect(engine.getSnapshot()).toMatchObject({ phase: 'active', muted: true });
    engine.dispose();
  });

  describe('a call that was hung up while connecting', () => {
    const invite = {
      type: 'call.invite' as const,
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio' as const,
      roomName: 'r',
      livekitUrl: 'ws://lk',
      livekitToken: 't',
      mlsEpoch: 5,
      expiresAtMs: 50_000,
    };
    const setup = () => {
      const realtime = createFakeRealtime();
      const callsApi = createMockCallsApi();
      const adapters: LiveKitAdapter[] = [];
      const engine = new CallEngine({
        callsApi,
        realtime,
        getAccessToken: async () => 'tok-bob',
        exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
        createAdapter: () => {
          const adapter = createFakeAdapter();
          adapters.push(adapter);
          return adapter;
        },
      });
      return { realtime, callsApi, adapters, engine };
    };

    it('does not touch the next call when its hang-up request returns late', async () => {
      const { realtime, callsApi, adapters, engine } = setup();
      const late: Array<() => void> = [];
      vi.mocked(callsApi.endCall).mockImplementation(() => new Promise((resolve) => late.push(resolve)));
      vi.mocked(callsApi.acceptCall).mockImplementation(() => new Promise(() => undefined));
      realtime.emit(invite);
      void engine.acceptCall();
      await vi.waitFor(() => expect(callsApi.acceptCall).toHaveBeenCalled());
      const ending = engine.endCall();
      await vi.waitFor(() => expect(late).toHaveLength(1));
      await engine.startCall('conv-2', 'audio');
      const next = engine.getSnapshot();
      late[0]!();
      await ending;
      expect(engine.getSnapshot()).toMatchObject({ phase: 'outgoing_ringing', callId: next.callId });
      expect(adapters.at(-1)!.disconnect).not.toHaveBeenCalled();
      engine.dispose();
    });

    it('does not touch the next call when its answer fails late', async () => {
      const { realtime, callsApi, adapters, engine } = setup();
      let fail: (err: Error) => void = () => undefined;
      vi.mocked(callsApi.acceptCall).mockImplementation(() => new Promise((_, reject) => (fail = reject)));
      realtime.emit(invite);
      const accepting = engine.acceptCall();
      await vi.waitFor(() => expect(callsApi.acceptCall).toHaveBeenCalled());
      await engine.endCall();
      await engine.startCall('conv-2', 'audio');
      const next = engine.getSnapshot();
      fail(new Error('late'));
      await accepting;
      expect(engine.getSnapshot()).toMatchObject({ phase: 'outgoing_ringing', callId: next.callId, errorCode: null });
      expect(adapters.at(-1)!.disconnect).not.toHaveBeenCalled();
      engine.dispose();
    });

    it.each(['answer', 'start'] as const)('still says why it failed when the server reports the end first (%s)', async (kind) => {
      const { realtime, callsApi, engine } = setup();
      const id = kind === 'answer' ? 'call-in-1' : 'call-1';
      const echo = async () =>
        realtime.emit({ type: 'call.ended', callId: id, conversationId: 'conv-1', reason: 'completed' });
      vi.mocked(callsApi.endCall).mockImplementation(echo);
      vi.mocked(callsApi.cancelCall).mockImplementation(echo);
      const broken = createFakeAdapter();
      vi.mocked(broken.connect).mockRejectedValue(new Error('no microphone'));
      (engine as unknown as { createAdapter: () => LiveKitAdapter }).createAdapter = () => broken;
      if (kind === 'answer') {
        realtime.emit(invite);
        await expect(engine.acceptCall()).rejects.toThrow('UNKNOWN');
        expect(callsApi.endCall).toHaveBeenCalled();
      } else {
        await expect(engine.startCall('conv-1', 'audio')).rejects.toThrow('UNKNOWN');
        expect(callsApi.cancelCall).toHaveBeenCalled();
      }
      expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', callId: id, errorCode: 'UNKNOWN' });
      engine.dispose();
    });

    it('is declined instead of answered when the answer was not sent yet', async () => {
      const realtime = createFakeRealtime();
      const callsApi = createMockCallsApi();
      let key: () => void = () => undefined;
      const engine = new CallEngine({
        callsApi,
        realtime,
        getAccessToken: async () => 'tok-bob',
        exportCallKey: () =>
          new Promise(
            (resolve) => (key = () => resolve({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) })),
          ),
        createAdapter: () => createFakeAdapter(),
      });
      realtime.emit(invite);
      const accepting = engine.acceptCall();
      await engine.endCall();
      key();
      await accepting;
      expect(callsApi.acceptCall).not.toHaveBeenCalled();
      expect(callsApi.declineCall).toHaveBeenCalledWith('tok-bob', 'call-in-1');
      engine.dispose();
    });
  });

  it('runs the full incoming call lifecycle (invite -> accept -> mute -> upgradeToVideo -> end) and emits completed event with positive durationMs', async () => {
    let clock = 10_000;
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const callEvents: CallEventRecord[] = [];

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32),
        keyHex: 'a'.repeat(64),
      }),
      createAdapter: () => adapter,
      onCallEvent: (e) => {
        callEvents.push(e);
      },
      now: () => clock,
    });

    expect(engine.getSnapshot().phase).toBe('idle');

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-ring-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });

    expect(engine.getSnapshot()).toMatchObject({
      phase: 'incoming_ringing',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callType: 'audio',
      direction: 'incoming',
    });
    await vi.waitFor(() => {
      expect(callsApi.markRinging).toHaveBeenCalledWith('tok-bob', 'call-in-1');
    });

    clock = 12_000;
    await engine.acceptCall();
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'active',
      muted: false,
      cameraOff: true,
    });
    expect(adapter.connectCalls).toEqual([
      {
        url: 'ws://127.0.0.1:4105',
        token: 'lk-callee-jwt',
        keyHex: 'a'.repeat(64),
        callType: 'audio',
      },
    ]);

    await engine.toggleMute();
    expect(engine.getSnapshot().muted).toBe(true);
    expect(adapter.setMicrophoneEnabled).toHaveBeenCalledWith(false);

    await engine.toggleSpeaker();
    expect(engine.getSnapshot().speakerOn).toBe(true);
    expect(adapter.setSpeakerEnabled).toHaveBeenCalledWith(true);

    await engine.upgradeToVideo();
    expect(engine.getSnapshot()).toMatchObject({ callType: 'video', cameraOff: false });
    expect(adapter.setCameraEnabled).toHaveBeenCalledWith(true, 'front');

    await engine.flipCamera();
    expect(engine.getSnapshot().facing).toBe('back');

    // Heartbeat fires every 30s while active
    await vi.advanceTimersByTimeAsync(30_000);
    expect(callsApi.heartbeatCall).toHaveBeenCalledTimes(1);
    expect(callsApi.heartbeatCall).toHaveBeenCalledWith('tok-bob', 'call-in-1');

    clock = 47_500;
    await engine.endCall();
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'ended',
      endReason: 'completed',
    });
    expect(callsApi.endCall).toHaveBeenCalledWith('tok-bob', 'call-in-1');
    expect(adapter.disconnect).toHaveBeenCalled();

    // Heartbeat stops after endCall
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callsApi.heartbeatCall).toHaveBeenCalledTimes(1);

    expect(callEvents).toEqual([
      {
        conversationId: 'conv-1',
        callEvent: {
          callId: 'call-in-1',
          callType: 'video',
          outcome: 'completed',
          durationMs: 35_500,
        },
      },
    ]);

    engine.dispose();
    expect(realtime.listeners.size).toBe(0);
  });

  it('disconnects from LiveKit before asking the server to end the call, so the room deletion never races a live connection', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => adapter,
      now: () => 10_000,
    });

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'video',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-ring-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });
    await engine.acceptCall();
    expect(engine.getSnapshot().phase).toBe('active');

    await engine.endCall();

    expect(adapter.disconnect).toHaveBeenCalledTimes(1);
    expect(callsApi.endCall).toHaveBeenCalledWith('tok-bob', 'call-in-1');
    const disconnectOrder = vi.mocked(adapter.disconnect).mock.invocationCallOrder[0]!;
    const endCallOrder = vi.mocked(callsApi.endCall).mock.invocationCallOrder[0]!;
    expect(disconnectOrder).toBeLessThan(endCallOrder);
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'completed' });
  });

  it('retries syncMailbox once when local MLS epoch is behind invite.mlsEpoch, and fails fast with EPOCH_MISMATCH if still mismatched', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    let epoch = 4;
    const syncMailbox = vi.fn(async () => {
      epoch = 5;
    });

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({
        epoch,
        keyBytes: new Uint8Array(32),
        keyHex: 'b'.repeat(64),
      }),
      syncMailbox,
      createAdapter: () => adapter,
    });

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-ring-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });

    await engine.acceptCall();
    expect(syncMailbox).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().phase).toBe('active');
    engine.dispose();

    // Now test unrecoverable mismatch (still behind after single syncMailbox retry)
    const realtime2 = createFakeRealtime();
    const adapter2 = createFakeAdapter();
    const syncMailbox2 = vi.fn(async () => undefined);
    const engine2 = new CallEngine({
      callsApi,
      realtime: realtime2,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({
        epoch: 3,
        keyBytes: new Uint8Array(32),
        keyHex: 'b'.repeat(64),
      }),
      syncMailbox: syncMailbox2,
      createAdapter: () => adapter2,
    });

    realtime2.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-ring-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });

    await expect(engine2.acceptCall()).rejects.toThrow('EPOCH_MISMATCH');
    expect(syncMailbox2).toHaveBeenCalledTimes(1);
    expect(adapter2.connect).not.toHaveBeenCalled();
    expect(engine2.getSnapshot()).toMatchObject({
      phase: 'ended',
      errorCode: 'EPOCH_MISMATCH',
    });
    engine2.dispose();
  });

  it('transitions outgoing call through ringing -> accepted -> active, handles E2EE_REQUIRED violation, and emits busy/cancelled events', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const callEvents: CallEventRecord[] = [];

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32),
        keyHex: 'c'.repeat(64),
      }),
      createAdapter: () => adapter,
      onCallEvent: (e) => {
        callEvents.push(e);
      },
    });

    await engine.startCall('conv-1', 'audio');
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'outgoing_ringing',
      callId: 'call-1',
      direction: 'outgoing',
    });

    realtime.emit({
      type: 'call.accepted',
      callId: 'call-1',
      calleeDeviceId: 'dev-bob',
      calleeAccountId: 'acc-bob',
    });
    expect(engine.getSnapshot().phase).toBe('active');

    // Adapter reports E2EE_REQUIRED -> engine terminates with E2EE_REQUIRED
    adapter.handlers.onE2eeViolation?.('E2EE_REQUIRED');
    await vi.waitFor(() => {
      expect(engine.getSnapshot()).toMatchObject({
        phase: 'ended',
        errorCode: 'E2EE_REQUIRED',
      });
    });
    expect(callsApi.endCall).toHaveBeenCalledWith('tok-alice', 'call-1', { cause: 'e2ee_required' });

    // Busy rejection on startCall emits busy event
    vi.mocked(callsApi.startCall).mockRejectedValueOnce(new CallsApiError('CALLEE_BUSY', 409));
    await expect(engine.startCall('conv-1', 'video')).rejects.toThrow('CALLEE_BUSY');
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'ended',
      errorCode: 'CALLEE_BUSY',
    });
    expect(callEvents.some((e) => e.callEvent.outcome === 'busy')).toBe(true);

    engine.dispose();
  });

  it('supports cancelCall while outgoing_ringing and declineCall while incoming_ringing', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const callEvents: CallEventRecord[] = [];

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32),
        keyHex: 'd'.repeat(64),
      }),
      createAdapter: () => adapter,
      onCallEvent: (e) => {
        callEvents.push(e);
      },
    });

    await engine.startCall('conv-1', 'audio');
    await engine.cancelCall();
    expect(callsApi.cancelCall).toHaveBeenCalledWith('tok-alice', 'call-1');
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'cancelled' });
    expect(callEvents[0]?.callEvent.outcome).toBe('cancelled');

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-2',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-bob',
      callerAccountId: 'acc-bob',
      callType: 'video',
      roomName: 'wt-call-call-in-2',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });
    await engine.declineCall();
    expect(callsApi.declineCall).toHaveBeenCalledWith('tok-alice', 'call-in-2');
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'declined' });

    engine.dispose();
  });

  it('keeps a clean cancelled state when the caller cancels while the LiveKit connect is still in flight', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    // LiveKit rejects an in-flight connect once the room is disconnected locally.
    let rejectConnect: (err: Error) => void = () => undefined;
    adapter.connect = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConnect = reject;
        }),
    );
    adapter.disconnect = vi.fn(async () => {
      adapter.disconnected = true;
      rejectConnect(new Error('Client initiated disconnect'));
    });
    const callsApi = createMockCallsApi();
    const callEvents: CallEventRecord[] = [];

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32),
        keyHex: 'e'.repeat(64),
      }),
      createAdapter: () => adapter,
      onCallEvent: (e) => {
        callEvents.push(e);
      },
    });

    const starting = engine.startCall('conv-1', 'audio').catch((err: unknown) => err);
    await vi.waitFor(() => {
      expect(adapter.connect).toHaveBeenCalled();
    });
    expect(engine.getSnapshot().phase).toBe('outgoing_ringing');

    await engine.cancelCall();
    await starting;

    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'cancelled', errorCode: null });
    expect(callsApi.cancelCall).toHaveBeenCalledTimes(1);
    expect(callEvents.map((e) => e.callEvent.outcome)).toEqual(['cancelled']);

    engine.dispose();
  });

  it('keeps the remote decline when call.ended arrives while the LiveKit connect is still in flight', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    let rejectConnect: (err: Error) => void = () => undefined;
    adapter.connect = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConnect = reject;
        }),
    );
    adapter.disconnect = vi.fn(async () => {
      adapter.disconnected = true;
      rejectConnect(new Error('Client initiated disconnect'));
    });
    const callsApi = createMockCallsApi();

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'f'.repeat(64) }),
      createAdapter: () => adapter,
    });

    const starting = engine.startCall('conv-1', 'audio').catch((err: unknown) => err);
    await vi.waitFor(() => {
      expect(adapter.connect).toHaveBeenCalled();
    });

    realtime.emit({ type: 'call.ended', callId: 'call-1', conversationId: 'conv-1', reason: 'declined' });
    await starting;

    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'declined', errorCode: null });
    expect(callsApi.cancelCall).not.toHaveBeenCalled();

    engine.dispose();
  });

  it('does not revive an accepted call that the caller ended while the LiveKit connect was still in flight', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    let resolveConnect: () => void = () => undefined;
    adapter.connect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve;
        }),
    );
    const callsApi = createMockCallsApi();

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'f'.repeat(64) }),
      createAdapter: () => adapter,
    });

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-ring-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });
    const phases: string[] = [];
    engine.subscribe((snap) => phases.push(snap.phase));
    const accepting = engine.acceptCall();
    await vi.waitFor(() => {
      expect(adapter.connect).toHaveBeenCalled();
    });

    realtime.emit({ type: 'call.ended', callId: 'call-in-1', conversationId: 'conv-1', reason: 'completed' });
    resolveConnect();
    await accepting;

    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'completed', errorCode: null });
    expect(phases).toContain('ended');
    expect(phases).not.toContain('active');

    engine.dispose();
  });

  it('shows E2EE_REQUIRED when the peer ends the call because of an E2EE violation', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'c'.repeat(64) }),
      createAdapter: () => adapter,
    });
    await engine.startCall('conv-1', 'audio');
    realtime.emit({ type: 'call.accepted', callId: 'call-1', calleeDeviceId: 'dev-bob', calleeAccountId: 'acc-bob' });

    realtime.emit({ type: 'call.ended', callId: 'call-1', conversationId: 'conv-1', reason: 'completed', cause: 'e2ee_required' });

    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'completed', errorCode: 'E2EE_REQUIRED' });

    engine.dispose();
  });

  it('tells the server the call ended because of an E2EE violation', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    const callsApi = createMockCallsApi();
    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-alice',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'c'.repeat(64) }),
      createAdapter: () => adapter,
    });
    await engine.startCall('conv-1', 'audio');
    realtime.emit({ type: 'call.accepted', callId: 'call-1', calleeDeviceId: 'dev-bob', calleeAccountId: 'acc-bob' });

    adapter.handlers.onE2eeViolation?.('E2EE_REQUIRED');
    await vi.waitFor(() => {
      expect(engine.getSnapshot().phase).toBe('ended');
    });

    expect(callsApi.endCall).toHaveBeenCalledWith('tok-alice', 'call-1', { cause: 'e2ee_required' });

    engine.dispose();
  });

  it('a hang-up while an accepted call is still connecting ends it once as completed, never passing through active or an error', async () => {
    const realtime = createFakeRealtime();
    const adapter = createFakeAdapter();
    let abortConnect: (err: Error) => void = () => undefined;
    vi.mocked(adapter.connect).mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          abortConnect = reject;
        }),
    );
    vi.mocked(adapter.disconnect).mockImplementation(async () => {
      adapter.disconnected = true;
      abortConnect(new Error('Client initiated disconnect'));
    });
    const callsApi = createMockCallsApi();

    const engine = new CallEngine({
      callsApi,
      realtime,
      getAccessToken: async () => 'tok-bob',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32),
        keyHex: 'e'.repeat(64),
      }),
      createAdapter: () => adapter,
    });

    realtime.emit({
      type: 'call.invite',
      callId: 'call-in-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'wt-call-call-in-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'lk-jwt',
      mlsEpoch: 5,
      expiresAtMs: 55_000,
    });
    await vi.waitFor(() => expect(engine.getSnapshot().phase).toBe('incoming_ringing'));

    const seen: Array<{ phase: string; errorCode: unknown }> = [];
    engine.subscribe((snap) => seen.push({ phase: snap.phase, errorCode: snap.errorCode }));

    const accepting = engine.acceptCall();
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalled());

    await engine.endCall();
    await accepting.catch(() => undefined);

    expect(adapter.disconnect).toHaveBeenCalled();
    expect(callsApi.endCall).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'completed', errorCode: null });
    expect(seen.map((x) => x.phase)).not.toContain('active');
    expect(seen.filter((x) => x.errorCode !== null)).toEqual([]);

    engine.dispose();
  });
});
