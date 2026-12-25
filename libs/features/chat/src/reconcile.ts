import type { StoredMessage } from '@wisetalk/client-store';

export interface ReconcileConcurrentStartInput {
  myAccountId: string;
  peerAccountId: string;
  localGroupId: string;
  incomingGroupId: string;
  localMessages: readonly StoredMessage[];
}

export interface ReconcileConcurrentStartResult {
  action: 'keep-local' | 'switch-to-incoming';
  winningGroupId: string;
  losingGroupId: string;
  /** Outgoing messages sent on the losing group that should be re-sent into the winning group. */
  messagesToResend: StoredMessage[];
}

/**
 * Deterministic 1:1 concurrent-start tie-breaker: lower `accountId` wins.
 * Returns `true` when our local group loses and we must switch to the peer's incoming group.
 */
export function shouldSwitchToIncomingGroup(myAccountId: string, peerAccountId: string): boolean {
  return myAccountId > peerAccountId;
}

/**
 * Resolves a concurrent 1:1 start when an incoming Welcome arrives for a peer that already has
 * a local 1:1 MLS group (`localGroupId !== incomingGroupId`).
 * - Lower `accountId` wins.
 * - If we lose (`myAccountId > peerAccountId`), we switch to `incomingGroupId` and return any
 *   pending/unsent/unconfirmed outgoing messages to re-send into the winning group.
 * - If we win (`myAccountId < peerAccountId`), we keep `localGroupId`.
 */
export function reconcileConcurrentStart(input: ReconcileConcurrentStartInput): ReconcileConcurrentStartResult {
  if (input.localGroupId === input.incomingGroupId) {
    return {
      action: 'keep-local',
      winningGroupId: input.localGroupId,
      losingGroupId: input.localGroupId,
      messagesToResend: [],
    };
  }

  if (shouldSwitchToIncomingGroup(input.myAccountId, input.peerAccountId)) {
    const messagesToResend = input.localMessages
      .filter((m) => m.isOutgoing && (m.receiptStatus === 'sending' || m.receiptStatus === 'sent'))
      .slice()
      .sort((a, b) => a.sentAt - b.sentAt || (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0));
    return {
      action: 'switch-to-incoming',
      winningGroupId: input.incomingGroupId,
      losingGroupId: input.localGroupId,
      messagesToResend,
    };
  }

  return {
    action: 'keep-local',
    winningGroupId: input.localGroupId,
    losingGroupId: input.incomingGroupId,
    messagesToResend: [],
  };
}
