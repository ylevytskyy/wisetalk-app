import { createCallsApi } from '@wisetalk/client-api';
import { CallEngine, createLiveKitAdapter, type CallSnapshot, type VoipBridge } from '@wisetalk/client-calls';
import { exportCallKey } from '@wisetalk/client-crypto';
import type { RealtimeClient } from '@wisetalk/client-realtime';
import { createSecretStore } from '@wisetalk/client-store';
import type { CallEngineLike } from '@wisetalk/features-calls';
import type { ChatEngine } from '@wisetalk/features-chat';
import { Platform } from 'react-native';

import { resolveAuthBaseUrl } from './auth-base-url';
import { getEndpoints } from './env';

const IDLE_CALL_SNAPSHOT: CallSnapshot = {
  phase: 'idle',
  callId: null,
  conversationId: null,
  callType: 'audio',
  callKind: null,
  direction: null,
  peerAccountId: null,
  peerDeviceId: null,
  localDeviceId: null,
  muted: false,
  cameraOff: true,
  speakerOn: false,
  facing: 'front',
  remoteParticipants: [],
  remoteTracks: [],
  localTracks: [],
  participants: [],
  activeGroupCalls: {},
  currentMlsEpoch: null,
  currentKeyIndex: 0,
  startedAtMs: null,
  connectedAtMs: null,
  endedAtMs: null,
  endReason: null,
  errorCode: null,
};

/** Safe inert call engine used while the session / chat engine finishes initializing. */
export const IDLE_CALL_ENGINE: CallEngineLike = {
  subscribe: () => () => undefined,
  getSnapshot: () => IDLE_CALL_SNAPSHOT,
  startCall: async () => {
    throw new Error('CallEngine is still initializing');
  },
  acceptCall: async () => undefined,
  declineCall: async () => undefined,
  cancelCall: async () => undefined,
  endCall: async () => undefined,
  toggleMute: async () => false,
  toggleSpeaker: async () => false,
  toggleCamera: async () => true,
  flipCamera: async () => 'front',
  upgradeToVideo: async () => undefined,
  reset: () => undefined,
};

let callEngineOverride: CallEngineLike | undefined;

/** Replaces the mobile CallEngine for route tests. Pass `undefined` to restore default construction. */
export function overrideCallEngine(engine: CallEngineLike | undefined): void {
  callEngineOverride = engine;
}

export function getCallEngineOverride(): CallEngineLike | undefined {
  return callEngineOverride;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** How call requests reach the server from this device. */
export function createCallsHttp(deviceId: string) {
  const secrets = createSecretStore();
  return {
    baseUrl: resolveAuthBaseUrl({
      platform: Platform.OS,
      restBaseUrl: () => getEndpoints().restBaseUrl,
      webApiOrigin: process.env.EXPO_PUBLIC_WEB_API_ORIGIN,
      dev: __DEV__,
    }),
    clientType: Platform.OS === 'web' ? ('web' as const) : ('native' as const),
    fingerprint: async () => (await secrets.get('install-id')) ?? deviceId,
  };
}

export function createMobileCallEngine(params: {
  deviceId: string;
  getAccessToken: () => Promise<string>;
  realtime: RealtimeClient;
  chatEngine: ChatEngine;
  systemCallFor?: VoipBridge['mediaFor'];
}): CallEngine {
  return new CallEngine({
    callsApi: createCallsApi(createCallsHttp(params.deviceId)),
    systemCallFor: params.systemCallFor,
    realtime: params.realtime,
    deviceId: params.deviceId,
    getAccessToken: params.getAccessToken,
    exportCallKey: async (conversationId) => {
      const conv = params.chatEngine
        .getSnapshot()
        .conversations.find((c) => c.conversationId === conversationId || c.groupId === conversationId);
      const groupIdHex = conv?.groupId ?? conversationId;
      return exportCallKey(hexToBytes(groupIdHex));
    },
    syncMailbox: () => params.chatEngine.drainMailbox(),
    createAdapter: () => createLiveKitAdapter(),
    onCallEvent: ({ conversationId, callEvent }) =>
      params.chatEngine.sendCallEvent(conversationId, callEvent).then(
        () => undefined,
        () => undefined,
      ),
  });
}
