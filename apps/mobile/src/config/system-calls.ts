import type { CallEngine, VoipBridge } from '@wisetalk/client-calls';

export interface SystemCallsParams {
  deviceId: string;
  engine: CallEngine;
  getAccessToken: () => Promise<string>;
  /** Settles once conversations and their keys are loaded. */
  ready: Promise<unknown>;
}

/** Browsers have no system call screen: calls ring over the open connection only. */
export function startSystemCalls(_params: SystemCallsParams): VoipBridge | undefined {
  return undefined;
}
