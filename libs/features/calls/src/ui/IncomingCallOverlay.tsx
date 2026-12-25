import { IncomingCallScreen } from '@wisetalk/ui-components';
import { StyleSheet, View } from 'react-native';

import { useCall } from '../context';
import { useCallsT } from '../i18n';

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1000,
    justifyContent: 'center',
  },
});

/**
 * Full-screen incoming call overlay mounted at the app layout level so incoming calls
 * ring over Conversations, Contacts, Settings, or ChatScreen.
 */
export function IncomingCallOverlay() {
  const { snapshot, peerName, acceptCall, declineCall } = useCall();
  const { t } = useCallsT();

  if (snapshot.phase !== 'incoming_ringing') {
    return null;
  }

  const isGroup = snapshot.callKind === 'group';
  const callTypeLabel = isGroup
    ? snapshot.callType === 'video'
      ? t('incoming.groupVideo')
      : t('incoming.groupAudio')
    : snapshot.callType === 'video'
      ? t('incoming.video')
      : t('incoming.audio');
  const callerName = peerName ?? t('participant.peerFallback');

  return (
    <View testID="incoming-call-overlay" style={styles.overlay}>
      <IncomingCallScreen
        callerName={callerName}
        callTypeLabel={callTypeLabel}
        labels={{
          accept: t('controls.accept'),
          decline: t('controls.decline'),
        }}
        onAccept={() => {
          void acceptCall().catch(() => undefined);
        }}
        onDecline={() => {
          void declineCall().catch(() => undefined);
        }}
      />
    </View>
  );
}
