import type { CallsApi, GetCallResponse } from '@wisetalk/client-api';
import { CallEngine, createVoipBridge, endCancelledCall, type LiveKitAdapter, type VoipBridge } from '@wisetalk/client-calls';
import * as SystemCalls from 'expo-callkit-telecom';

import { startSystemCalls } from './system-calls';

jest.mock('@wisetalk/client-store', () => ({ createSecretStore: () => ({ get: async () => 'install-1' }) }));

type NativeEvent = Record<string, unknown>;
/** The faked native half (jest.telecom-native.js); everything above it is the library's own JavaScript. */
const native = (globalThis as unknown as { telecomNative: unknown }).telecomNative as {
  sessions: unknown[];
  token: string | null;
  emit(name: string, event: NativeEvent): void;
  listenerCount(): number;
} & Record<string, (...args: never[]) => unknown>;

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

function session(callId = 'call-1', status = 'ringing') {
  return {
    id: 'os-1',
    status,
    origin: 'incoming',
    incomingCallEvent: {
      eventId: callId,
      serverCallId: callId,
      hasVideo: false,
      caller: { id: 'conv-1', displayName: 'WiseTalk Call' },
      metadata: { callId, conversationId: 'conv-1', callType: 'audio', mlsEpoch: 5, expiresAtMs: 1 },
    },
  };
}

function setup(options: { platform?: 'ios' | 'android'; call?: Partial<GetCallResponse>; ready?: Promise<unknown> } = {}) {
  const order: string[] = [];
  let onFrame: (frame: never) => void = () => undefined;
  const state: GetCallResponse = {
    callId: 'call-1',
    conversationId: 'conv-1',
    callType: 'audio',
    state: 'RINGING',
    mlsEpoch: 5,
    startedAtMs: 1,
    ...options.call,
  };
  const callsApi = {
    getCall: jest.fn(async () => state),
    markRinging: jest.fn(async () => undefined),
    acceptCall: jest.fn(async () => {
      state.state = 'ACTIVE';
      return { callId: 'call-1', roomName: 'r', livekitUrl: 'ws://lk', livekitToken: 't', mlsEpoch: 5 };
    }),
    declineCall: jest.fn(async () => undefined),
    endCall: jest.fn(async () => undefined),
    heartbeatCall: jest.fn(async () => undefined),
  };
  const setMicrophoneEnabled = jest.fn(async () => undefined);
  let bridge: VoipBridge | undefined;
  const engine = new CallEngine({
    callsApi: callsApi as unknown as CallsApi,
    realtime: { addCallListener: (listener) => ((onFrame = listener as never), () => undefined) },
    getAccessToken: async () => 'token',
    exportCallKey: async () => ({ epoch: 5, keyBytes: new Uint8Array(32), keyHex: 'a'.repeat(64) }),
    systemCallFor: (callId) => bridge?.mediaFor(callId),
    createAdapter: () =>
      ({
        connect: async ({ systemCall }: Parameters<LiveKitAdapter['connect']>[0]) => {
          order.push('room');
          if (systemCall) order.push(`activated:${await systemCall.activate()}`);
          order.push('microphone');
        },
        disconnect: async () => undefined,
        setMicrophoneEnabled,
        on: () => () => undefined,
      }) as unknown as LiveKitAdapter,
  });
  bridge = createVoipBridge({
    systemCalls: SystemCalls,
    platform: options.platform ?? 'android',
    engine,
    callsApi: callsApi as unknown as CallsApi,
    getAccessToken: async () => 'token',
    ready: options.ready ?? Promise.resolve(),
  });
  const invite = () =>
    onFrame({
      type: 'call.invite',
      callId: 'call-1',
      conversationId: 'conv-1',
      callerDeviceId: 'dev-alice',
      callerAccountId: 'acc-alice',
      callType: 'audio',
      roomName: 'r',
      livekitUrl: 'ws://lk',
      livekitToken: 't',
      mlsEpoch: 5,
      expiresAtMs: 1,
    } as never);
  const push = async () => {
    native.sessions = [session()];
    native.emit('onIncomingCallReported', { id: 'os-1' });
    await flush();
  };
  return { engine, bridge, callsApi, state, order, invite, push, setMicrophoneEnabled, frame: (f: object) => onFrame(f as never) };
}

let current: ReturnType<typeof setup> | undefined;
const start = (options?: Parameters<typeof setup>[0]) => (current = setup(options));

beforeEach(() => {
  jest.useFakeTimers();
  native.sessions = [];
  native.token = null;
  for (const name of ['answerCall', 'fulfillIncomingCallAnswered', 'failIncomingCallConnected', 'reportCallEnded', 'setMuted']) {
    jest.spyOn(native as never, name as never).mockImplementation((async () => undefined) as never);
  }
});

afterEach(() => {
  current?.bridge.dispose();
  current?.engine.dispose();
  current = undefined;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('a call the push brought', () => {
  it('is accepted when answered on the system screen, and confirmed only once the room is connected', async () => {
    const t = start();
    await t.push();
    expect(t.engine.getSnapshot()).toMatchObject({ phase: 'incoming_ringing', callId: 'call-1', peerAccountId: null });
    expect(t.callsApi.markRinging).toHaveBeenCalled();

    native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
    await flush();
    expect(t.callsApi.acceptCall).toHaveBeenCalledWith('token', 'call-1');
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledTimes(1);
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledWith('req-1');
    expect(t.order).toEqual(['room', 'activated:true', 'microphone']);
    expect(t.engine.getSnapshot().phase).toBe('active');
  });

  it('waits on an iPhone for the call audio before the microphone starts', async () => {
    const t = start({ platform: 'ios' });
    await t.push();
    native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
    await flush();
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledWith('req-1');
    expect(t.order).toEqual(['room']);
    native.emit('onAudioSessionActivated', { calls: [] });
    await flush();
    expect(t.order).toEqual(['room', 'activated:true', 'microphone']);
  });

  it('is accepted when it was answered before the app had started', async () => {
    let loaded: () => void = () => undefined;
    native.sessions = [session('call-1', 'connecting')];
    const t = start({ ready: new Promise<void>((resolve) => (loaded = resolve)) });
    native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
    await flush();
    expect(t.callsApi.acceptCall).not.toHaveBeenCalled();
    loaded();
    await flush();
    expect(t.callsApi.acceptCall).toHaveBeenCalledTimes(1);
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledWith('req-1');
  });

  it('is declined on the server when declined on the system screen', async () => {
    const t = start();
    await t.push();
    native.sessions = [];
    native.emit('onCallEnded', { id: 'os-1', session: session() });
    await flush();
    expect(t.callsApi.declineCall).toHaveBeenCalledWith('token', 'call-1');
    expect(t.engine.getSnapshot()).toMatchObject({ phase: 'ended', endReason: 'declined' });
    expect(native.reportCallEnded).not.toHaveBeenCalled();
  });

  it('stops ringing when the server says it is over, without a cancel push', async () => {
    const t = start({ platform: 'ios' });
    await t.push();
    t.state.state = 'ENDED';
    t.state.endReason = 'cancelled';
    await jest.advanceTimersByTimeAsync(3_000);
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'remoteEnded');
    expect(t.engine.getSnapshot().phase).toBe('ended');
  });

  it('stops ringing when another device took it', async () => {
    const t = start();
    await t.push();
    t.state.state = 'ACTIVE';
    await jest.advanceTimersByTimeAsync(3_000);
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'answeredElsewhere');
    expect(t.engine.getSnapshot().phase).toBe('ended');
  });

  it('is closed on the system screen when the answer fails', async () => {
    const t = start();
    t.callsApi.acceptCall.mockRejectedValue(new Error('offline'));
    await t.push();
    native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
    await flush();
    expect(native.fulfillIncomingCallAnswered).not.toHaveBeenCalled();
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'failed');
    expect(t.engine.getSnapshot().phase).toBe('ended');
  });

  it('that was already over when the phone woke up closes at once and never rings in the app', async () => {
    const t = start({ call: { state: 'ENDED', endReason: 'missed' } });
    await t.push();
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'unanswered');
    expect(t.engine.getSnapshot().phase).toBe('idle');
  });
});

describe('a call that rings in the open app too', () => {
  it('learns who calls from the open connection', async () => {
    const t = start();
    await t.push();
    t.invite();
    expect(t.engine.getSnapshot()).toMatchObject({ phase: 'incoming_ringing', peerAccountId: 'acc-alice' });
  });

  it('answered in the app is answered on the system screen once', async () => {
    const t = start();
    t.invite();
    await t.push();
    (native.answerCall as unknown as jest.Mock).mockImplementation(async () =>
      native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-9' }),
    );
    await t.engine.acceptCall();
    await flush();
    expect(native.answerCall).toHaveBeenCalledTimes(1);
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledWith('req-9');
    expect(t.callsApi.acceptCall).toHaveBeenCalledTimes(1);
  });

  it('answered in the app before the push arrives still stops the system ringing', async () => {
    const t = start();
    t.invite();
    await t.engine.acceptCall();
    (native.answerCall as unknown as jest.Mock).mockImplementation(async () =>
      native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-2' }),
    );
    await t.push();
    expect(native.fulfillIncomingCallAnswered).toHaveBeenCalledWith('req-2');
    expect(t.callsApi.acceptCall).toHaveBeenCalledTimes(1);
    expect(native.reportCallEnded).not.toHaveBeenCalled();
  });

  it('declined in the app closes the system screen', async () => {
    const t = start();
    t.invite();
    await t.push();
    await t.engine.declineCall();
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'declinedElsewhere');
  });

  it('closes the system screen when the caller hangs up', async () => {
    const t = start();
    t.invite();
    await t.push();
    t.frame({ type: 'call.ended', callId: 'call-1', reason: 'cancelled' });
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'remoteEnded');
  });
});

describe('a connected call', () => {
  const connect = async () => {
    const t = start();
    await t.push();
    native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
    await flush();
    return t;
  };

  it('ends when hung up on the system screen', async () => {
    const t = await connect();
    native.emit('onCallEnded', { id: 'os-1', session: session('call-1', 'connected') });
    await flush();
    expect(t.callsApi.endCall).toHaveBeenCalledWith('token', 'call-1');
    expect(t.engine.getSnapshot().phase).toBe('ended');
  });

  it('is muted from the system screen, and the system screen follows the app', async () => {
    const t = await connect();
    native.emit('onSetMutedAction', { id: 'os-1', isMuted: true });
    await flush();
    expect(t.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    expect(t.engine.getSnapshot().muted).toBe(true);
    expect(native.setMuted).not.toHaveBeenCalled();
    await t.engine.toggleMute();
    expect(native.setMuted).toHaveBeenCalledWith('os-1', false);
  });
});

it('a mute pressed on the system screen before the app took the call is kept', async () => {
  const t = start();
  await t.push();
  native.emit('onSetMutedAction', { id: 'os-1', isMuted: true });
  await flush();
  expect(t.engine.getSnapshot().muted).toBe(false);
  native.emit('onCallAnswered', { id: 'os-1', requestId: 'req-1' });
  await flush();
  expect(t.engine.getSnapshot()).toMatchObject({ phase: 'active', muted: true });
});

it('a group call that is over loses its banner as well', async () => {
  const t = start({ call: { kind: 'group', state: 'ACTIVE' } });
  await t.push();
  expect(Object.keys(t.engine.getSnapshot().activeGroupCalls)).toEqual(['conv-1']);
  t.state.state = 'ENDED';
  await jest.advanceTimersByTimeAsync(3_000);
  await flush();
  expect(t.engine.getSnapshot().phase).toBe('ended');
  expect(t.engine.getSnapshot().activeGroupCalls).toEqual({});
});

it('an unanswered group call stops ringing but can still be joined from its banner', async () => {
  const t = start({ call: { kind: 'group', state: 'ACTIVE' } });
  await t.push();
  expect(t.engine.getSnapshot()).toMatchObject({ phase: 'incoming_ringing', callKind: 'group' });
  native.emit('onCallReportedEnded', { id: 'os-1', session: session(), reason: 'unanswered' });
  await flush();
  expect(t.engine.getSnapshot().phase).toBe('ended');
  expect(Object.keys(t.engine.getSnapshot().activeGroupCalls)).toEqual(['conv-1']);
});

it('a bridge that is gone listens to nothing', () => {
  const before = native.listenerCount();
  const t = start();
  expect(native.listenerCount()).toBeGreaterThan(before);
  t.bridge.dispose();
  expect(native.listenerCount()).toBe(before);
});

describe('the background cancel message', () => {
  const message = (callId: string) => ({ notification: null, data: { type: 'callEnded', callId, dataString: null } });

  it('ends only the ringing call it names', async () => {
    native.sessions = [session('call-1')];
    expect(await endCancelledCall(message('call-2'), SystemCalls)).toBe(false);
    expect(native.reportCallEnded).not.toHaveBeenCalled();
    expect(await endCancelledCall(message('call-1'), SystemCalls)).toBe(true);
    expect(native.reportCallEnded).toHaveBeenCalledWith('os-1', 'remoteEnded');
  });

  it('leaves an answered call and other messages alone', async () => {
    native.sessions = [session('call-1', 'connected')];
    expect(await endCancelledCall(message('call-1'), SystemCalls)).toBe(false);
    expect(await endCancelledCall({ data: { type: 'other', callId: 'call-1' } }, SystemCalls)).toBe(false);
    expect(await endCancelledCall(undefined, SystemCalls)).toBe(false);
    expect(native.reportCallEnded).not.toHaveBeenCalled();
  });
});

describe('the push token', () => {
  const sent = () =>
    (globalThis.fetch as jest.Mock).mock.calls.map(([url, init]) => ({ url, method: init.method, body: JSON.parse(init.body) }));

  it('is sent for the signed-in device, again after a change, and retried when the server is away', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    fetchMock.mockImplementation(async () => ({ ok: true, status: 204, json: async () => undefined }) as Response);
    const t = start();
    native.token = 'voip-1';
    const running = startSystemCalls({
      deviceId: 'dev-1',
      engine: t.engine,
      getAccessToken: async () => 'token',
      ready: Promise.resolve(),
    });
    await flush();
    expect(sent()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(5_000);
    await flush();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({
      url: expect.stringContaining('/v1/devices/me/push-tokens'),
      method: 'PUT',
      body: { platform: 'ios', tokenKind: 'apns_voip', token: 'voip-1' },
    });

    native.emit('onVoIPPushTokenUpdated', { token: 'voip-2', type: 'APNS_VOIP' });
    await flush();
    expect(sent()[2]?.body).toMatchObject({ token: 'voip-2' });

    running?.dispose();
    native.emit('onVoIPPushTokenUpdated', { token: 'voip-3', type: 'APNS_VOIP' });
    await flush();
    expect(sent()).toHaveLength(3);
  });
});
