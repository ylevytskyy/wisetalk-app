import { createCallsApi, createPushTokensApi } from '@wisetalk/client-api';
import { createVoipBridge, registerVoipPushToken, type VoipBridge } from '@wisetalk/client-calls';
import Constants from 'expo-constants';
import * as SystemCalls from 'expo-callkit-telecom';
import { PermissionsAndroid, Platform } from 'react-native';

import { createCallsHttp } from './calls';
import type { SystemCallsParams } from './system-calls';

/** Android has no time to ask once a call rings on a locked phone, so it asks after sign-in. */
async function requestAndroidCallPermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const { POST_NOTIFICATIONS, RECORD_AUDIO } = PermissionsAndroid.PERMISSIONS;
  await PermissionsAndroid.requestMultiple(
    Number(Platform.Version) >= 33 ? [POST_NOTIFICATIONS, RECORD_AUDIO] : [RECORD_AUDIO],
  );
}

/** Shows incoming calls on the phone's own call screen and registers this device for call pushes. */
export function startSystemCalls(params: SystemCallsParams): VoipBridge | undefined {
  const http = createCallsHttp(params.deviceId);
  const bridge = createVoipBridge({
    systemCalls: SystemCalls,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    engine: params.engine,
    callsApi: createCallsApi(http),
    getAccessToken: params.getAccessToken,
    ready: params.ready,
  });
  const stopPushToken = registerVoipPushToken({
    source: SystemCalls,
    api: createPushTokensApi(http),
    getAccessToken: params.getAccessToken,
    bundleId: Constants.expoConfig?.ios?.bundleIdentifier,
  });
  void requestAndroidCallPermissions().catch(() => undefined);
  return {
    mediaFor: (callId) => bridge.mediaFor(callId),
    dispose: () => {
      stopPushToken();
      bridge.dispose();
    },
  };
}
