import type { CallsApi } from '@wisetalk/client-api';
import type {
  VoipAnsweredEvent,
  VoipBridge,
  VoipBridgeHandlers,
  VoipCallActiveCheck,
  VoipEndedEvent,
} from './voip-bridge';

export const WISETALK_ANDROID_CALL_CANCEL_TASK = 'WISETALK_ANDROID_CALL_CANCEL_TASK';

const moduleLoadAnsweredQueue: VoipAnsweredEvent[] = [];
const moduleLoadEndedQueue: VoipEndedEvent[] = [];
let moduleLoadCallkit: CallKitTelecomModule | null = null;
let moduleLoadLivekit: LiveKitAudioModule | null = null;

/**
 * M0 SC §4: Register `expo-callkit-telecom` listeners at module-load time so killed-state
 * `answered` events queued natively flush into JS immediately on bundle load.
 * No-ops gracefully in non-RN / Vitest environments where native modules are absent.
 */
function bootstrapModuleLoadListeners(): void {
  const req = (globalThis as { require?: (id: string) => unknown }).require;
  if (typeof req !== 'function') return;
  try {
    const lkModName = '@livekit/react-native';
    const lk = req(lkModName) as LiveKitAudioModule | undefined;
    if (lk && typeof lk.registerGlobals === 'function') {
      moduleLoadLivekit = lk;
      lk.registerGlobals({ autoConfigureAudioSession: false });
    }
  } catch {
    // Native LiveKit module not present (e.g. Node/Vitest).
  }
  try {
    const ckModName = 'expo-callkit-telecom';
    const ck = req(ckModName) as CallKitTelecomModule | undefined;
    if (ck && typeof ck.addListener === 'function') {
      moduleLoadCallkit = ck;
      ck.addListener('answered', (raw) => {
        const callId = typeof raw['callId'] === 'string' ? raw['callId'] : '';
        const requestId = typeof raw['requestId'] === 'string' ? raw['requestId'] : '';
        const conversationId =
          typeof raw['conversationId'] === 'string' ? raw['conversationId'] : undefined;
        if (!callId || !requestId) return;
        moduleLoadAnsweredQueue.push(
          conversationId !== undefined ? { callId, requestId, conversationId } : { callId, requestId },
        );
      });
      ck.addListener('ended', (raw) => {
        const callId = typeof raw['callId'] === 'string' ? raw['callId'] : '';
        const reason = typeof raw['reason'] === 'string' ? raw['reason'] : undefined;
        if (!callId) return;
        moduleLoadEndedQueue.push(reason !== undefined ? { callId, reason } : { callId });
      });
      ck.addListener('audioSessionDidActivate', () => {
        moduleLoadLivekit?.audioSessionDidActivate?.();
      });
    }
  } catch {
    // Native CallKit/Telecom module not present (e.g. Node/Vitest).
  }
}

bootstrapModuleLoadListeners();

export interface NativeSubscription {
  remove(): void;
}

export interface CallKitTelecomModule {
  addListener(
    eventName: string,
    handler: (event: Record<string, unknown>) => void,
  ): NativeSubscription;
  fulfillIncomingCallConnected(requestId: string): Promise<void>;
  reportCallEnded(callId: string, reason?: string): Promise<void>;
}

export interface LiveKitAudioModule {
  registerGlobals(options?: { autoConfigureAudioSession?: boolean }): void;
  audioSessionDidActivate?(): void;
}

export interface TaskManagerModule {
  defineTask(
    taskName: string,
    executor: (body: { data?: Record<string, unknown>; error?: unknown }) => Promise<void>,
  ): void;
}

export interface NativeVoipBridgeDeps {
  platform?: 'ios' | 'android';
  callkit?: CallKitTelecomModule;
  livekit?: LiveKitAudioModule;
  callsApi?: Pick<CallsApi, 'getCall'>;
  getAccessToken?: () => Promise<string>;
}

export interface AndroidCancelTaskDeps {
  taskManager: TaskManagerModule;
  callkit: Pick<CallKitTelecomModule, 'reportCallEnded'>;
  getActiveRingingCallId: () => string | null;
}

export interface AndroidPermissionsDeps {
  apiLevel: number;
  requestMultiple: (permissions: string[]) => Promise<Record<string, string>>;
}

/**
 * M0 SC §5.3 & §5.8: Registers the Android `expo-task-manager` headless task for data-only FCM
 * `callEnded` messages. Calls `reportCallEnded` ONLY when payload `callId` matches the active
 * ringing call so stale or mismatched cancel pushes never dismiss an unrelated call.
 */
export function registerAndroidCancelHeadlessTask(deps: AndroidCancelTaskDeps): void {
  deps.taskManager.defineTask(WISETALK_ANDROID_CALL_CANCEL_TASK, async (body) => {
    const data = body?.data;
    if (!data || data['type'] !== 'callEnded') return;
    const callId = typeof data['callId'] === 'string' ? data['callId'] : null;
    if (!callId) return;
    const activeCallId = deps.getActiveRingingCallId();
    if (activeCallId === null || activeCallId !== callId) return;
    await deps.callkit.reportCallEnded(callId, 'remoteEnded');
  });
}

/**
 * M0 SC §5.11: On iOS, the local/cellular network permission prompt never appears during a
 * background VoIP push wake. Call this once on the app's first foreground launch to prime it.
 */
export async function primeIosNetworkPermission(
  edgeBaseUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const base = edgeBaseUrl.replace(/\/+$/, '');
  try {
    await fetchFn(`${base}/health`, { method: 'HEAD' });
  } catch {
    // Priming only needs the OS network stack to trigger the permission prompt.
  }
}

/**
 * M0 SC §5.6: On Android 13+ (API 33+), `POST_NOTIFICATIONS` and `RECORD_AUDIO` must be
 * requested before the first call arrives, not at Answer time.
 */
export async function requestAndroidCallPermissions(
  deps: AndroidPermissionsDeps,
): Promise<{ notifications: boolean; microphone: boolean }> {
  const permissions =
    deps.apiLevel >= 33
      ? ['android.permission.POST_NOTIFICATIONS', 'android.permission.RECORD_AUDIO']
      : ['android.permission.RECORD_AUDIO'];
  const results = await deps.requestMultiple(permissions);
  const notifications =
    deps.apiLevel >= 33 ? results['android.permission.POST_NOTIFICATIONS'] === 'granted' : true;
  const microphone = results['android.permission.RECORD_AUDIO'] === 'granted';
  return { notifications, microphone };
}

/**
 * Native iOS CallKit / Android Core-Telecom VoIP bridge (M0 SC §4, §5.2, §5.12, §5.14).
 * Registers listeners immediately so natively queued killed-state `answered` events flush cleanly
 * when `CallEngine` attaches, and always fulfills CallKit with `event.requestId` (not `callId`).
 */
export function createNativeVoipBridge(deps: NativeVoipBridgeDeps = {}): VoipBridge {
  const callkit = deps.callkit ?? moduleLoadCallkit ?? undefined;
  const livekit = deps.livekit ?? moduleLoadLivekit ?? undefined;
  const subscriptions: NativeSubscription[] = [];

  // M0 SC §5.12: iOS CallKit owns the AVAudioSession; prevent LiveKit from auto-configuring it.
  if (deps.livekit && (deps.platform === 'ios' || deps.platform === undefined)) {
    livekit?.registerGlobals({ autoConfigureAudioSession: false });
  }

  let handlers: VoipBridgeHandlers | null = null;
  let activeRingingCallId: string | null = null;
  const queuedAnswered: VoipAnsweredEvent[] = deps.callkit ? [] : moduleLoadAnsweredQueue.splice(0);
  const queuedEnded: VoipEndedEvent[] = deps.callkit ? [] : moduleLoadEndedQueue.splice(0);

  const dispatchAnswered = async (event: VoipAnsweredEvent) => {
    if (!handlers) {
      queuedAnswered.push(event);
      return;
    }
    try {
      await handlers.onAnswered(event);
      // M0 SC §4: fulfillIncomingCallConnected takes the answered event's requestId, NOT callId.
      if (event.requestId) {
        await callkit?.fulfillIncomingCallConnected(event.requestId);
      }
    } catch {
      if (event.callId) {
        await callkit?.reportCallEnded(event.callId, 'failed');
      }
    }
  };

  const dispatchEnded = (event: VoipEndedEvent) => {
    if (!handlers) {
      queuedEnded.push(event);
      return;
    }
    handlers.onEnded(event);
  };

  if (callkit) {
    subscriptions.push(
      callkit.addListener('answered', (raw) => {
        const callId = typeof raw['callId'] === 'string' ? raw['callId'] : '';
        const requestId = typeof raw['requestId'] === 'string' ? raw['requestId'] : '';
        const conversationId =
          typeof raw['conversationId'] === 'string' ? raw['conversationId'] : undefined;
        if (!callId || !requestId) return;
        const event: VoipAnsweredEvent =
          conversationId !== undefined ? { callId, requestId, conversationId } : { callId, requestId };
        void dispatchAnswered(event);
      }),
    );

    subscriptions.push(
      callkit.addListener('ended', (raw) => {
        const callId = typeof raw['callId'] === 'string' ? raw['callId'] : '';
        const reason = typeof raw['reason'] === 'string' ? raw['reason'] : undefined;
        if (!callId) return;
        dispatchEnded(reason !== undefined ? { callId, reason } : { callId });
      }),
    );

    subscriptions.push(
      callkit.addListener('audioSessionDidActivate', () => {
        // M0 SC §5.12: notify LiveKit WebRTC when CallKit activates the audio session.
        livekit?.audioSessionDidActivate?.();
      }),
    );
  }

  return {
    attach(nextHandlers) {
      handlers = nextHandlers;
      while (queuedAnswered.length > 0) {
        const ev = queuedAnswered.shift()!;
        void dispatchAnswered(ev);
      }
      while (queuedEnded.length > 0) {
        const ev = queuedEnded.shift()!;
        dispatchEnded(ev);
      }
    },

    setActiveRingingCallId(callId) {
      activeRingingCallId = callId;
    },

    async reportCallEnded(callId, reason = 'remoteEnded') {
      if (activeRingingCallId === callId) {
        activeRingingCallId = null;
      }
      await callkit?.reportCallEnded(callId, reason);
    },

    async verifyIncomingCallStillActive(callId): Promise<VoipCallActiveCheck> {
      if (!deps.callsApi || !deps.getAccessToken) {
        return { active: true };
      }
      const token = await deps.getAccessToken();
      const state = await deps.callsApi.getCall(token, callId);
      if (state.state === 'ENDED') {
        if (activeRingingCallId === callId) {
          activeRingingCallId = null;
        }
        await callkit?.reportCallEnded(callId, 'remoteEnded');
        return { active: false, endReason: state.endReason };
      }
      return { active: true };
    },

    dispose() {
      handlers = null;
      activeRingingCallId = null;
      for (const sub of subscriptions) {
        sub.remove();
      }
      subscriptions.length = 0;
    },
  };
}

export function createVoipBridge(deps: NativeVoipBridgeDeps = {}): VoipBridge {
  return createNativeVoipBridge(deps);
}
