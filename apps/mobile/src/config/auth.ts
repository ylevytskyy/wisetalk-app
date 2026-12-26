import { createMessageStore } from '@wisetalk/client-store';
import { configureAuth } from '@wisetalk/features-auth';
import { Platform } from 'react-native';

import { resolveAuthBaseUrl } from './auth-base-url';
import { createMobileMediaCache } from './chat';
import { getEndpoints } from './env';

/** Wires features-auth to this app's edge address and platform. Imported by the route layouts that need a signed-in state. */
configureAuth({
  baseUrl: resolveAuthBaseUrl({ platform: Platform.OS, restBaseUrl: () => getEndpoints().restBaseUrl, webApiOrigin: process.env.EXPO_PUBLIC_WEB_API_ORIGIN, dev: __DEV__ }),
  clientType: Platform.OS === 'web' ? 'web' : 'native',
  deviceName: `WiseTalk ${Platform.OS}`,
  wipeHistory: async () => {
    const [messages, media] = await Promise.all([createMessageStore(), createMobileMediaCache()]);
    await Promise.all([messages.clearAll(), media.clearAll()]);
  },
});
