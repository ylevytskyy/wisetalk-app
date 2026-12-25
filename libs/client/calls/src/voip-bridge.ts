/**
 * Platform files are picked by the bundler (`voip-bridge.native.ts`, `voip-bridge.web.ts`);
 * this file holds the shared contract and fallback used where neither applies.
 * Platform files must only `import type` from this file to avoid self-import cycles in Metro.
 */

export interface VoipAnsweredEvent {
  callId: string;
  requestId: string;
  conversationId?: string;
}

export interface VoipEndedEvent {
  callId: string;
  reason?: string;
}

export interface VoipBridgeHandlers {
  onAnswered: (event: VoipAnsweredEvent) => void | Promise<void>;
  onEnded: (event: VoipEndedEvent) => void;
}

export interface VoipCallActiveCheck {
  active: boolean;
  endReason?: 'completed' | 'declined' | 'cancelled' | 'missed';
}

export interface VoipBridge {
  attach(handlers: VoipBridgeHandlers): void;
  setActiveRingingCallId(callId: string | null): void;
  reportCallEnded(callId: string, reason?: string): Promise<void>;
  verifyIncomingCallStillActive(callId: string): Promise<VoipCallActiveCheck>;
  dispose(): void;
}

export function createVoipBridge(): VoipBridge {
  throw new Error('client-calls: no platform VoipBridge (expected .web or .native)');
}
