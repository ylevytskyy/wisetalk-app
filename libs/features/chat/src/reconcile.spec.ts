import type { StoredMessage } from '@wisetalk/client-store';
import { describe, expect, it } from 'vitest';
import { decodeChatPayload, encodeChatPayload } from './receipts';
import { reconcileConcurrentStart, shouldSwitchToIncomingGroup } from './reconcile';

const makeMsg = (overrides: Partial<StoredMessage>): StoredMessage => ({
  messageId: 'm-1',
  conversationId: 'conv-1',
  senderAccountId: 'acc-bob',
  senderDeviceId: 'dev-bob',
  body: 'hello',
  sentAt: 1000,
  receivedAt: 1000,
  receiptStatus: 'sent',
  isOutgoing: true,
  ...overrides,
});

describe('reconcileConcurrentStart', () => {
  it('picks lower accountId deterministically', () => {
    expect(shouldSwitchToIncomingGroup('acc-bob', 'acc-alice')).toBe(true);
    expect(shouldSwitchToIncomingGroup('acc-alice', 'acc-bob')).toBe(false);
    expect(shouldSwitchToIncomingGroup('acc-alice', 'acc-alice')).toBe(false);
  });

  it('switches to incoming group and returns pending outgoing messages sorted by sentAt when local accountId is higher', () => {
    const m2 = makeMsg({ messageId: 'm-2', sentAt: 2000, receiptStatus: 'sending' });
    const m1 = makeMsg({ messageId: 'm-1', sentAt: 1000, receiptStatus: 'sent' });
    const delivered = makeMsg({ messageId: 'm-3', sentAt: 1500, receiptStatus: 'delivered' });
    const incoming = makeMsg({ messageId: 'm-4', sentAt: 1200, isOutgoing: false, receiptStatus: 'delivered' });

    const res = reconcileConcurrentStart({
      myAccountId: 'acc-bob',
      peerAccountId: 'acc-alice',
      localGroupId: 'group-bob',
      incomingGroupId: 'group-alice',
      localMessages: [m2, delivered, incoming, m1],
    });

    expect(res.action).toBe('switch-to-incoming');
    expect(res.winningGroupId).toBe('group-alice');
    expect(res.losingGroupId).toBe('group-bob');
    expect(res.messagesToResend.map((m) => m.messageId)).toEqual(['m-1', 'm-2']);
  });

  it('keeps local group with zero resends when local accountId is lower', () => {
    const res = reconcileConcurrentStart({
      myAccountId: 'acc-alice',
      peerAccountId: 'acc-bob',
      localGroupId: 'group-alice',
      incomingGroupId: 'group-bob',
      localMessages: [makeMsg({ senderAccountId: 'acc-alice' })],
    });

    expect(res.action).toBe('keep-local');
    expect(res.winningGroupId).toBe('group-alice');
    expect(res.losingGroupId).toBe('group-bob');
    expect(res.messagesToResend).toEqual([]);
  });
});

describe('receipts payload codec', () => {
  it('round-trips text, receipt, and typing payloads', () => {
    const text = { type: 'text' as const, messageId: 'm-1', body: 'Привіт', sentAt: 1234, senderAccountId: 'acc-a' };
    expect(decodeChatPayload(encodeChatPayload(text))).toEqual(text);

    const receipt = { type: 'receipt' as const, kind: 'read' as const, messageIds: ['m-1', 'm-2'] };
    expect(decodeChatPayload(encodeChatPayload(receipt))).toEqual(receipt);

    const typing = { type: 'typing' as const, state: 'typing' as const };
    expect(decodeChatPayload(encodeChatPayload(typing))).toEqual(typing);
  });

  it('returns null for malformed JSON or invalid shapes', () => {
    const enc = new TextEncoder();
    expect(decodeChatPayload(enc.encode('not-json'))).toBeNull();
    expect(decodeChatPayload(enc.encode(JSON.stringify({ type: 'text', messageId: '', body: 'x', sentAt: 1 })))).toBeNull();
    expect(decodeChatPayload(enc.encode(JSON.stringify({ type: 'receipt', kind: 'read', messageIds: [] })))).toBeNull();
    expect(decodeChatPayload(enc.encode(JSON.stringify({ type: 'typing', state: 'invalid' })))).toBeNull();
  });
});
