import { describe, expect, it, vi } from 'vitest';
import type { CallsApi } from '@wisetalk/client-api';
import {
  createNativeVoipBridge,
  primeIosNetworkPermission,
  registerAndroidCancelHeadlessTask,
  requestAndroidCallPermissions,
  WISETALK_ANDROID_CALL_CANCEL_TASK,
  type CallKitTelecomModule,
  type LiveKitAudioModule,
  type TaskManagerModule,
} from './voip-bridge.native';

function createFakeCallKitModule() {
  const listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  const mod: CallKitTelecomModule & {
    emit: (name: string, payload: Record<string, unknown>) => void;
  } = {
    addListener: vi.fn((name, handler) => {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(handler);
      return {
        remove: () => {
          set?.delete(handler);
        },
      };
    }),
    fulfillIncomingCallConnected: vi.fn(async () => undefined),
    reportCallEnded: vi.fn(async () => undefined),
    emit(name, payload) {
      for (const fn of listeners.get(name) ?? []) {
        fn(payload);
      }
    },
  };
  return mod;
}

describe('voip-bridge.native', () => {
  it('queues module-load answered events and calls fulfillIncomingCallConnected with requestId (not callId)', async () => {
    const callkit = createFakeCallKitModule();
    const livekit: LiveKitAudioModule = {
      registerGlobals: vi.fn(),
      audioSessionDidActivate: vi.fn(),
    };

    const bridge = createNativeVoipBridge({
      platform: 'ios',
      callkit,
      livekit,
    });

    expect(livekit.registerGlobals).toHaveBeenCalledWith({ autoConfigureAudioSession: false });

    // Simulate killed-state answered event arriving BEFORE CallEngine attaches handlers
    callkit.emit('answered', {
      callId: 'call-99',
      requestId: 'req-uuid-1234',
      conversationId: 'conv-1',
    });
    callkit.emit('audioSessionDidActivate', {});

    const onAnswered = vi.fn(async () => undefined);
    const onEnded = vi.fn();
    bridge.attach({ onAnswered, onEnded });

    await vi.waitFor(() => {
      expect(onAnswered).toHaveBeenCalledWith({
        callId: 'call-99',
        requestId: 'req-uuid-1234',
        conversationId: 'conv-1',
      });
    });
    expect(callkit.fulfillIncomingCallConnected).toHaveBeenCalledWith('req-uuid-1234');
    expect(callkit.fulfillIncomingCallConnected).not.toHaveBeenCalledWith('call-99');
    expect(livekit.audioSessionDidActivate).toHaveBeenCalledTimes(1);

    bridge.dispose();
  });

  it('fires reportCallEnded from the Android headless task ONLY when payload callId matches the active ringing call', async () => {
    const callkit = createFakeCallKitModule();
    let registeredTask: ((body: { data?: Record<string, unknown> }) => Promise<void>) | undefined;
    const taskManager: TaskManagerModule = {
      defineTask: vi.fn((name, executor) => {
        if (name === WISETALK_ANDROID_CALL_CANCEL_TASK) {
          registeredTask = executor;
        }
      }),
    };

    let activeRingingCallId: string | null = 'call-active-1';
    registerAndroidCancelHeadlessTask({
      taskManager,
      callkit,
      getActiveRingingCallId: () => activeRingingCallId,
    });

    expect(taskManager.defineTask).toHaveBeenCalledWith(
      WISETALK_ANDROID_CALL_CANCEL_TASK,
      expect.any(Function),
    );
    expect(registeredTask).toBeDefined();

    // Non-matching callId -> ignored
    await registeredTask!({
      data: { type: 'callEnded', callId: 'call-other-2' },
    });
    expect(callkit.reportCallEnded).not.toHaveBeenCalled();

    // Non-callEnded payload -> ignored
    await registeredTask!({
      data: { type: 'callInvite', callId: 'call-active-1' },
    });
    expect(callkit.reportCallEnded).not.toHaveBeenCalled();

    // Matching callId -> reports call ended
    await registeredTask!({
      data: { type: 'callEnded', callId: 'call-active-1' },
    });
    expect(callkit.reportCallEnded).toHaveBeenCalledTimes(1);
    expect(callkit.reportCallEnded).toHaveBeenCalledWith('call-active-1', 'remoteEnded');

    // When no active ringing call -> ignored
    activeRingingCallId = null;
    await registeredTask!({
      data: { type: 'callEnded', callId: 'call-active-1' },
    });
    expect(callkit.reportCallEnded).toHaveBeenCalledTimes(1);
  });

  it('checks GET /v1/calls/:callId on iOS background wake and ends CallKit if already ENDED', async () => {
    const callkit = createFakeCallKitModule();
    const callsApi = {
      getCall: vi.fn(async () => ({
        callId: 'call-cancelled',
        conversationId: 'conv-1',
        callType: 'audio' as const,
        state: 'ENDED' as const,
        endReason: 'cancelled' as const,
        mlsEpoch: 1,
        startedAtMs: 1000,
        endedAtMs: 2000,
      })),
    } as unknown as CallsApi;

    const bridge = createNativeVoipBridge({
      platform: 'ios',
      callkit,
      callsApi,
      getAccessToken: async () => 'tok-ios',
    });

    const endedResult = await bridge.verifyIncomingCallStillActive('call-cancelled');
    expect(endedResult).toEqual({ active: false, endReason: 'cancelled' });
    expect(callsApi.getCall).toHaveBeenCalledWith('tok-ios', 'call-cancelled');
    expect(callkit.reportCallEnded).toHaveBeenCalledWith('call-cancelled', 'remoteEnded');

    vi.mocked(callsApi.getCall).mockResolvedValueOnce({
      callId: 'call-live',
      conversationId: 'conv-1',
      callType: 'video',
      state: 'RINGING',
      mlsEpoch: 2,
      startedAtMs: 3000,
    });

    const liveResult = await bridge.verifyIncomingCallStillActive('call-live');
    expect(liveResult).toEqual({ active: true });

    bridge.dispose();
  });

  it('primes iOS network permission on first foreground and requests Android 13+ POST_NOTIFICATIONS + RECORD_AUDIO', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    await primeIosNetworkPermission('https://edge.wisetalk.example/', fetchMock);
    expect(fetchMock).toHaveBeenCalledWith('https://edge.wisetalk.example/health', {
      method: 'HEAD',
    });

    const requestMultiple = vi.fn(async () => ({
      'android.permission.POST_NOTIFICATIONS': 'granted',
      'android.permission.RECORD_AUDIO': 'granted',
    }));
    const granted = await requestAndroidCallPermissions({
      apiLevel: 33,
      requestMultiple,
    });
    expect(requestMultiple).toHaveBeenCalledWith([
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.RECORD_AUDIO',
    ]);
    expect(granted).toEqual({ notifications: true, microphone: true });
  });
});
