import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallsApi } from '@wisetalk/client-api';
import type { CallServerFrame } from '@wisetalk/client-realtime';
import { CallEngine, epochToKeyIndex } from './call-engine';
import type { LiveKitAdapter, LiveKitAdapterEvents } from './livekit-adapter';
import { IndexedExternalE2EEKeyProvider } from './livekit-adapter.web';
import { KeyProviderEvent } from 'livekit-client';

function createFakeAdapter() {
  let handlers: LiveKitAdapterEvents = {};
  const staged: Array<{ index: number; keyHex: string }> = [];
  const switched: number[] = [];
  const connected: Array<{ keyIndex?: number; keyHex: string }> = [];
  let disconnectedCount = 0;

  const adapter: LiveKitAdapter = {
    connect: vi.fn(async (params) => {
      connected.push({ keyIndex: params.keyIndex, keyHex: params.keyHex });
    }),
    disconnect: vi.fn(async () => {
      disconnectedCount += 1;
    }),
    setMicrophoneEnabled: vi.fn(async () => undefined),
    setCameraEnabled: vi.fn(async () => undefined),
    flipCamera: vi.fn(async () => 'back' as const),
    setSpeakerEnabled: vi.fn(async () => undefined),
    stageCallKey: vi.fn(async (index, keyHex) => {
      staged.push({ index, keyHex });
    }),
    switchCallKey: vi.fn(async (index) => {
      switched.push(index);
    }),
    on: (h) => {
      handlers = h;
      return () => {
        handlers = {};
      };
    },
  };

  return {
    adapter,
    staged,
    switched,
    connected,
    getHandlers: () => handlers,
    getDisconnectedCount: () => disconnectedCount,
  };
}

function createFakeCallsApi(): CallsApi {
  return {
    startCall: vi.fn(async () => ({
      callId: 'gcall-1',
      roomName: 'wt-call-gcall-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'tok-start',
      expiresAtMs: Date.now() + 45_000,
      state: 'ACTIVE',
      kind: 'group',
      participants: [{ accountId: 'acc-alice', deviceId: 'dev-alice', joinedAtMs: 1000 }],
    })),
    markRinging: vi.fn(async () => undefined),
    acceptCall: vi.fn(async () => ({
      callId: 'gcall-1',
      roomName: 'wt-call-gcall-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'tok-accept',
      mlsEpoch: 4,
    })),
    declineCall: vi.fn(async () => undefined),
    cancelCall: vi.fn(async () => undefined),
    endCall: vi.fn(async () => undefined),
    heartbeatCall: vi.fn(async () => undefined),
    getCall: vi.fn(async () => ({
      callId: 'gcall-1',
      conversationId: 'group-1',
      callType: 'video',
      state: 'ACTIVE',
      mlsEpoch: 4,
      startedAtMs: 1000,
      kind: 'group',
      participants: [],
    })),
    joinCall: vi.fn(async () => ({
      callId: 'gcall-1',
      conversationId: 'group-1',
      callType: 'video',
      roomName: 'wt-call-gcall-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'tok-join',
      mlsEpoch: 5,
      participants: [
        { accountId: 'acc-alice', deviceId: 'dev-alice', joinedAtMs: 1000 },
        { accountId: 'acc-bob', deviceId: 'dev-bob', joinedAtMs: 2000 },
      ],
    })),
    leaveCall: vi.fn(async () => ({ callEnded: false, remainingParticipants: 1 })),
    getActiveGroupCall: vi.fn(async () => ({ activeCall: null })),
  };
}

describe('CallEngine — Group Calls & MLS Epoch Rotation (M8 S3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not enter the room when a group call is left while the join is on its way', async () => {
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    const joined = await callsApi.joinCall!('jwt', 'gcall-1');
    let join: () => void = () => undefined;
    vi.mocked(callsApi.joinCall!).mockImplementation(() => new Promise((resolve) => (join = () => resolve(joined))));
    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => fake.adapter,
    });
    const joining = engine.joinGroupCall('group-1', 'gcall-1', 'audio');
    await vi.waitFor(() => expect(callsApi.joinCall).toHaveBeenCalledTimes(2));
    let left: () => void = () => undefined;
    vi.mocked(callsApi.leaveCall!).mockImplementationOnce(
      () => new Promise((resolve) => (left = () => resolve({ callEnded: false, remainingParticipants: 1 }))),
    );
    const leaving = engine.leaveGroupCall();
    join();
    await joining;
    left();
    await leaving;
    expect(fake.connected).toEqual([]);
    // Once for the hang-up, once more because the join reached the server after it.
    expect(callsApi.leaveCall).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().phase).toBe('ended');
  });

  it.each(['connect', 'E2EE_REQUIRED'] as const)('says why the call failed when the server reports the end first (%s)', async (cause) => {
    let onFrame: (frame: CallServerFrame) => void = () => undefined;
    const callsApi = createFakeCallsApi();
    vi.mocked(callsApi.leaveCall!).mockImplementation(async () => {
      onFrame({ type: 'call.ended', callId: 'gcall-1', conversationId: 'group-1', reason: 'completed' });
      return { callEnded: true, remainingParticipants: 0 };
    });
    const fake = createFakeAdapter();
    if (cause === 'connect') vi.mocked(fake.adapter.connect).mockRejectedValue(new Error('no microphone'));
    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: (listener) => ((onFrame = listener), () => undefined) },
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => fake.adapter,
    });
    const joining = engine.joinGroupCall('group-1', 'gcall-1', 'audio');
    if (cause === 'connect') await expect(joining).rejects.toThrow('UNKNOWN');
    else {
      await joining;
      fake.getHandlers().onE2eeViolation?.('E2EE_REQUIRED');
      await vi.waitFor(() => expect(callsApi.leaveCall).toHaveBeenCalled());
    }
    const errorCode = cause === 'connect' ? 'UNKNOWN' : cause;
    await vi.waitFor(() => expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', errorCode }));
    engine.dispose();
  });

  it('a late reply to leaving a connecting group call does not touch the next call', async () => {
    const callsApi = createFakeCallsApi();
    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
      createAdapter: () => createFakeAdapter().adapter,
    });
    vi.mocked(callsApi.joinCall!).mockImplementation(() => new Promise(() => undefined));
    void engine.joinGroupCall('group-1', 'gcall-0', 'audio');
    await vi.waitFor(() => expect(callsApi.joinCall).toHaveBeenCalled());
    let left: () => void = () => undefined;
    vi.mocked(callsApi.leaveCall!).mockImplementationOnce(
      () => new Promise((resolve) => (left = () => resolve({ callEnded: false, remainingParticipants: 1 }))),
    );
    const leaving = engine.leaveGroupCall();
    await vi.waitFor(() => expect(callsApi.leaveCall).toHaveBeenCalled());
    await engine.startGroupCall('group-2', 'audio');
    left();
    await leaving;
    expect(engine.getSnapshot()).toMatchObject({ phase: 'active', conversationId: 'group-2' });
    expect(engine.getSnapshot().activeGroupCalls['group-1']).toMatchObject({ callId: 'gcall-0', callType: 'audio' });
    engine.dispose();
  });

  it('runs stage-then-switch for non-removal commits, supersedes rapid commits, and switches immediately on removal', async () => {
    vi.useFakeTimers();
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    let currentEpoch = 4;

    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: currentEpoch,
        keyBytes: new Uint8Array(32).fill(currentEpoch),
        keyHex: currentEpoch.toString(16).padStart(2, '0').repeat(32),
      }),
      createAdapter: () => fake.adapter,
      stageGraceMs: 1_500,
      heartbeatIntervalMs: 60_000,
    });

    await engine.startGroupCall('group-1', 'video');
    expect(engine.getSnapshot().phase).toBe('active');
    expect(engine.getSnapshot().currentKeyIndex).toBe(epochToKeyIndex(4));
    expect(fake.connected[0]?.keyIndex).toBe(4);

    // Non-removal commit: epoch 4 -> 5 stages immediately, does NOT switch yet.
    currentEpoch = 5;
    await engine.handleMlsEpochAdvanced({ conversationId: 'group-1', newEpoch: 5, isRemoval: false });
    expect(fake.staged).toEqual([{ index: 5, keyHex: '05'.repeat(32) }]);
    expect(fake.switched).toEqual([]);

    // Rapid follow-up commit before grace window: epoch 5 -> 6 supersedes epoch 5 timer.
    vi.advanceTimersByTime(500);
    currentEpoch = 6;
    await engine.handleMlsEpochAdvanced({ conversationId: 'group-1', newEpoch: 6, isRemoval: false });
    expect(fake.staged).toHaveLength(2);
    expect(fake.switched).toEqual([]);

    vi.advanceTimersByTime(1_500);
    await Promise.resolve();
    expect(fake.switched).toEqual([6]);

    // Removal commit: epoch 6 -> 7 stages and switches IMMEDIATELY (no grace delay).
    currentEpoch = 7;
    await engine.handleMlsEpochAdvanced({ conversationId: 'group-1', newEpoch: 7, isRemoval: true });
    expect(fake.switched).toEqual([6, 7]);
    expect(engine.getSnapshot().currentKeyIndex).toBe(7);

    engine.dispose();
  });

  it('handles group call.invite without markRinging, routes accept to joinGroupCall at current epoch, and keeps decline local-only', async () => {
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    let listener: ((f: CallServerFrame) => void) | undefined;

    const engine = new CallEngine({
      callsApi,
      realtime: {
        addCallListener: (fn) => {
          listener = fn;
          return () => undefined;
        },
      },
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: 9, // ahead of StartCall epoch 4 — must NOT fail with EPOCH_MISMATCH
        keyBytes: new Uint8Array(32).fill(9),
        keyHex: '09'.repeat(32),
      }),
      createAdapter: () => fake.adapter,
      heartbeatIntervalMs: 60_000,
    });

    listener?.({
      type: 'call.invite',
      callId: 'gcall-1',
      conversationId: 'group-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'video',
      callKind: 'group',
      roomName: 'wt-call-gcall-1',
      livekitUrl: 'ws://127.0.0.1:4105',
      livekitToken: 'ring-tok',
      mlsEpoch: 4,
      expiresAtMs: Date.now() + 45_000,
    });

    expect(callsApi.markRinging).not.toHaveBeenCalled();
    expect(engine.getSnapshot().activeGroupCalls['group-1']?.callId).toBe('gcall-1');

    // Declining a group invite is local-only (never calls server declineCall).
    await engine.declineCall();
    expect(callsApi.declineCall).not.toHaveBeenCalled();
    expect(engine.getSnapshot().activeGroupCalls['group-1']?.callId).toBe('gcall-1');

    // Joining from the banner connects at current epoch 9 (no EPOCH_MISMATCH).
    await engine.joinGroupCall('group-1', 'gcall-1', 'video');
    expect(callsApi.joinCall).toHaveBeenCalledWith('jwt', 'gcall-1');
    expect(fake.connected[0]?.keyIndex).toBe(9);
    expect(engine.getSnapshot().phase).toBe('active');

    // E2EE_REQUIRED in a group call calls leaveCall (never endCall).
    fake.getHandlers().onE2eeViolation?.('E2EE_REQUIRED');
    await new Promise((r) => setTimeout(r, 10));
    expect(callsApi.leaveCall).toHaveBeenCalledWith('jwt', 'gcall-1');
    expect(callsApi.endCall).not.toHaveBeenCalled();

    engine.dispose();
  });

  it('IndexedExternalE2EEKeyProvider configures keyringSize=256 and stages without switching sender', async () => {
    const provider = new IndexedExternalE2EEKeyProvider();
    expect(provider.getOptions().keyringSize).toBe(256);

    const events: Array<{ keyIndex?: number; updateCurrentKeyIndex: boolean }> = [];
    provider.on(KeyProviderEvent.SetKey, (keyInfo, updateCurrentKeyIndex) => {
      events.push({ keyIndex: keyInfo.keyIndex, updateCurrentKeyIndex });
    });

    await provider.stageKeyAtIndex(4, '04'.repeat(32));
    await provider.switchToKeyIndex(4);
    await provider.stageKeyAtIndex(20, '14'.repeat(32));

    expect(provider.getActiveKeyIndex()).toBe(4);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(4);
    expect(events).toEqual([
      { keyIndex: 4, updateCurrentKeyIndex: false },
      { keyIndex: 4, updateCurrentKeyIndex: true },
      { keyIndex: 20, updateCurrentKeyIndex: false },
    ]);

    await provider.switchToKeyIndex(20);
    expect(provider.getActiveKeyIndex()).toBe(20);
    expect(provider.getLatestManuallySetKeyIndex()).toBe(20);
  });

  it('guards against out-of-order async handleMlsEpochAdvanced and exposes localDeviceId', async () => {
    vi.useFakeTimers();
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();

    let resolveSlowExport!: (m: { epoch: number; keyBytes: Uint8Array; keyHex: string }) => void;
    let exportCount = 0;

    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      deviceId: 'dev-alice',
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => {
        exportCount += 1;
        if (exportCount === 1) {
          return { epoch: 4, keyBytes: new Uint8Array(32).fill(4), keyHex: '04'.repeat(32) };
        }
        if (exportCount === 2) {
          // Slow non-removal E+1 (epoch 5) that resolves AFTER removal E+2 (epoch 6).
          return await new Promise((resolve) => {
            resolveSlowExport = resolve;
          });
        }
        return { epoch: 6, keyBytes: new Uint8Array(32).fill(6), keyHex: '06'.repeat(32) };
      },
      createAdapter: () => fake.adapter,
      stageGraceMs: 1_500,
      heartbeatIntervalMs: 60_000,
    });

    await engine.startGroupCall('group-1', 'video');
    expect(engine.getSnapshot().localDeviceId).toBe('dev-alice');

    const slowNonRemoval = engine.handleMlsEpochAdvanced({
      conversationId: 'group-1',
      newEpoch: 5,
      isRemoval: false,
    });
    const fastRemoval = engine.handleMlsEpochAdvanced({
      conversationId: 'group-1',
      newEpoch: 6,
      isRemoval: true,
    });
    await fastRemoval;
    expect(engine.getSnapshot().currentMlsEpoch).toBe(6);
    expect(engine.getSnapshot().currentKeyIndex).toBe(6);

    // Now resolve the stale epoch-5 export; it must NOT overwrite epoch 6 or schedule a backwards switch.
    resolveSlowExport({ epoch: 5, keyBytes: new Uint8Array(32).fill(5), keyHex: '05'.repeat(32) });
    await slowNonRemoval;
    vi.advanceTimersByTime(2_000);
    await Promise.resolve();

    expect(engine.getSnapshot().currentMlsEpoch).toBe(6);
    expect(engine.getSnapshot().currentKeyIndex).toBe(6);
    expect(fake.switched).toEqual([6]);

    engine.dispose();
  });

  it('backfills participant accountId on call.participant_joined and avoids duplicate leaveCall on connect failure', async () => {
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    let listener: ((f: CallServerFrame) => void) | undefined;

    const engine = new CallEngine({
      callsApi,
      realtime: {
        addCallListener: (fn) => {
          listener = fn;
          return () => undefined;
        },
      },
      deviceId: 'dev-alice',
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: 4,
        keyBytes: new Uint8Array(32).fill(4),
        keyHex: '04'.repeat(32),
      }),
      createAdapter: () => fake.adapter,
      heartbeatIntervalMs: 60_000,
    });

    await engine.startGroupCall('group-1', 'video');

    // LiveKit connects dev-charlie before WS call.participant_joined arrives.
    fake.getHandlers().onParticipantConnected?.('dev-charlie');
    expect(engine.getSnapshot().participants.find((p) => p.deviceId === 'dev-charlie')?.accountId).toBe('');

    listener?.({
      type: 'call.participant_joined',
      callId: 'gcall-1',
      conversationId: 'group-1',
      accountId: 'acc-charlie',
      deviceId: 'dev-charlie',
      joinedAtMs: 3000,
      participantCount: 2,
    });
    expect(engine.getSnapshot().participants.find((p) => p.deviceId === 'dev-charlie')?.accountId).toBe('acc-charlie');
    engine.dispose();

    // Verify joinGroupCall only calls leaveCall once if LiveKit connect fails.
    const callsApi2 = createFakeCallsApi();
    const failingAdapter = createFakeAdapter();
    vi.mocked(failingAdapter.adapter.connect).mockRejectedValueOnce(new Error('LK_CONNECT_FAIL'));
    const engine2 = new CallEngine({
      callsApi: callsApi2,
      realtime: { addCallListener: () => () => undefined },
      deviceId: 'dev-bob',
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32).fill(5),
        keyHex: '05'.repeat(32),
      }),
      createAdapter: () => failingAdapter.adapter,
      heartbeatIntervalMs: 60_000,
    });

    await expect(engine2.joinGroupCall('group-1', 'gcall-1', 'video')).rejects.toThrow();
    expect(callsApi2.leaveCall).toHaveBeenCalledTimes(1);
    engine2.dispose();
  });

  it('leaving a group call while LiveKit is still connecting leaves once, never passing through active or an error', async () => {
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    let abortConnect: (err: Error) => void = () => undefined;
    vi.mocked(fake.adapter.connect).mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          abortConnect = reject;
        }),
    );
    vi.mocked(fake.adapter.disconnect).mockImplementation(async () => {
      abortConnect(new Error('Client initiated disconnect'));
    });
    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      deviceId: 'dev-bob',
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32).fill(5),
        keyHex: '05'.repeat(32),
      }),
      createAdapter: () => fake.adapter,
      heartbeatIntervalMs: 60_000,
    });

    const seen: Array<{ phase: string; errorCode: unknown }> = [];
    engine.subscribe((snap) => seen.push({ phase: snap.phase, errorCode: snap.errorCode }));

    const joining = engine.joinGroupCall('group-1', 'gcall-1', 'video');
    await vi.waitFor(() => expect(fake.adapter.connect).toHaveBeenCalled());

    await engine.leaveGroupCall();
    await joining.catch(() => undefined);

    expect(callsApi.leaveCall).toHaveBeenCalledTimes(1);
    expect(callsApi.leaveCall).toHaveBeenCalledWith('jwt', 'gcall-1');
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', errorCode: null });
    expect(seen.map((x) => x.phase)).not.toContain('active');
    expect(seen.filter((x) => x.errorCode !== null)).toEqual([]);
    engine.dispose();
  });

  it('leaving, rejoining the same group call and leaving again signals both leaves and goes active then ended each time', async () => {
    const callsApi = createFakeCallsApi();
    const fake = createFakeAdapter();
    const engine = new CallEngine({
      callsApi,
      realtime: { addCallListener: () => () => undefined },
      deviceId: 'dev-bob',
      getAccessToken: async () => 'jwt',
      exportCallKey: async () => ({
        epoch: 5,
        keyBytes: new Uint8Array(32).fill(5),
        keyHex: '05'.repeat(32),
      }),
      createAdapter: () => fake.adapter,
      heartbeatIntervalMs: 60_000,
    });
    const phases: string[] = [];
    engine.subscribe((snap) => {
      if (phases.at(-1) !== snap.phase) phases.push(snap.phase);
    });

    await engine.joinGroupCall('group-1', 'gcall-1', 'video');
    expect(engine.getSnapshot().phase).toBe('active');
    await engine.leaveGroupCall();
    expect(engine.getSnapshot().phase).toBe('ended');

    await engine.joinGroupCall('group-1', 'gcall-1', 'video');
    expect(engine.getSnapshot().phase).toBe('active');
    await engine.leaveGroupCall();

    expect(callsApi.leaveCall).toHaveBeenCalledTimes(2);
    expect(callsApi.leaveCall).toHaveBeenNthCalledWith(1, 'jwt', 'gcall-1');
    expect(callsApi.leaveCall).toHaveBeenNthCalledWith(2, 'jwt', 'gcall-1');
    expect(callsApi.joinCall).toHaveBeenCalledTimes(2);
    expect(callsApi.joinCall).toHaveBeenNthCalledWith(1, 'jwt', 'gcall-1');
    expect(callsApi.joinCall).toHaveBeenNthCalledWith(2, 'jwt', 'gcall-1');
    expect(fake.adapter.connect).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().phase).toBe('ended');
    const activeOrEnded = phases.filter((p) => p === 'active' || p === 'ended');
    expect(activeOrEnded).toEqual(['active', 'ended', 'active', 'ended']);
    engine.dispose();
  });
});
