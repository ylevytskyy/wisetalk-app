import { createMessageStore } from '@wisetalk/client-store';
import { i18n as authI18n, useAuth, useAuthState } from '@wisetalk/features-auth';
import { LinkDeviceAuthScreen, type DevicesEngine } from '@wisetalk/features-devices';
import { Redirect, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { createMobileDevicesEngine, setPendingLinkHistory } from '../../config/devices';

export default function LinkDeviceRoute() {
  const router = useRouter();
  const auth = useAuth();
  const { status } = useAuthState();
  const [engine, setEngine] = useState<DevicesEngine | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void createMessageStore().then((messageStore) => {
      if (!active) return;
      const devEngine = createMobileDevicesEngine({
        getAccessToken: () => auth.getAccessToken(),
        messageStore,
        syncDelegate: {
          addOwnDevice: async () => undefined,
          removeOwnDevice: async () => undefined,
          reloadAllConversations: async () => undefined,
          adoptLinkedSession: async (input) => {
            const pending = devEngine.getPendingHistorySession();
            if (pending) {
              setPendingLinkHistory({ sessionId: pending.sessionId, linkSecret: pending.linkSecret });
            }
            await auth.adoptLinkedSession(input);
          },
          clearAuthSession: () => auth.clearSession(),
        },
      });
      setEngine(devEngine);
    });
    return () => {
      active = false;
    };
  }, [auth]);

  if (status === 'signedIn') return <Redirect href="/home" />;
  if (!engine) return null;

  const deviceName = Platform.OS === 'web' ? 'WiseTalk Web' : `WiseTalk ${Platform.OS}`;

  return (
    <LinkDeviceAuthScreen
      engine={engine}
      deviceName={deviceName}
      language={authI18n.language}
      onLinked={() => router.replace('/home')}
      onBackToPhone={() => router.replace('/phone')}
    />
  );
}
