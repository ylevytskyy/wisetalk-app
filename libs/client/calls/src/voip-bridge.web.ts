import type { VoipBridge } from './voip-bridge';

/** Web no-op VoIP bridge: browsers receive incoming calls over the active RealtimeClient WS. */
export function createVoipBridge(): VoipBridge {
  return {
    attach() {
      // No native CallKit/Telecom bridge on web.
    },
    setActiveRingingCallId() {
      // No-op on web.
    },
    async reportCallEnded() {
      // No-op on web.
    },
    async verifyIncomingCallStillActive() {
      return { active: true };
    },
    dispose() {
      // No-op on web.
    },
  };
}
