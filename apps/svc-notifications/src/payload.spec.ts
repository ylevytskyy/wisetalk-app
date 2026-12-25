import { describe, expect, it } from 'vitest';
import { NotificationsError } from './notifications.errors';
import { buildGroupCallAlertPushPayload, buildVoipPushPayload } from './payload';

describe('buildVoipPushPayload', () => {
  const validInvite = {
    kind: 'invite' as const,
    callId: 'call-123',
    conversationId: 'conv-456',
    callType: 'video' as const,
    roomName: 'wt-call-call-123',
    livekitUrl: 'wss://lk.example.test',
    livekitToken: 'jwt-ring-token',
    mlsEpoch: 7,
    expiresAtMs: 1_790_000_060_000,
  };

  it('builds a zero-plaintext callInvite payload with only allowlisted opaque fields', () => {
    const payload = buildVoipPushPayload(validInvite);

    expect(payload).toEqual({
      type: 'callInvite',
      callId: 'call-123',
      conversationId: 'conv-456',
      callType: 'video',
      roomName: 'wt-call-call-123',
      livekitUrl: 'wss://lk.example.test',
      livekitToken: 'jwt-ring-token',
      mlsEpoch: 7,
      expiresAtMs: 1_790_000_060_000,
    });
  });

  it('builds a minimal callEnded payload without LiveKit credentials', () => {
    const payload = buildVoipPushPayload({
      kind: 'cancel',
      callId: 'call-123',
      conversationId: 'conv-456',
      callType: 'audio',
      expiresAtMs: 1_790_000_060_000,
    });

    expect(payload).toEqual({
      type: 'callEnded',
      callId: 'call-123',
      conversationId: 'conv-456',
      callType: 'audio',
      expiresAtMs: 1_790_000_060_000,
    });
  });

  it.each([
    'callerName',
    'displayName',
    'name',
    'phone',
    'phoneNumber',
    'callerPhone',
    'handle',
    'senderName',
    'title',
    'body',
    'alert',
  ])('rejects forbidden plaintext PII field %s with PLAINTEXT_FIELD_REJECTED', (forbiddenKey) => {
    const polluted = { ...validInvite, [forbiddenKey]: '+380501234567' };

    expect(() => buildVoipPushPayload(polluted as never)).toThrowError(NotificationsError);
    try {
      buildVoipPushPayload(polluted as never);
    } catch (err) {
      expect((err as NotificationsError).code).toBe('PLAINTEXT_FIELD_REJECTED');
    }
  });

  it('strips unexpected non-PII extra keys so only allowlisted fields leave the service', () => {
    const withExtra = { ...validInvite, internalTrace: 'debug-123' };

    const payload = buildVoipPushPayload(withExtra as never);

    expect(Object.keys(payload).sort()).toEqual([
      'callId',
      'callType',
      'conversationId',
      'expiresAtMs',
      'livekitToken',
      'livekitUrl',
      'mlsEpoch',
      'roomName',
      'type',
    ]);
  });

  it('rejects missing required fields with INVALID_REQUEST', () => {
    expect(() =>
      buildVoipPushPayload({
        ...validInvite,
        callId: '',
      }),
    ).toThrowError(NotificationsError);

    expect(() =>
      buildVoipPushPayload({
        ...validInvite,
        expiresAtMs: 0,
      }),
    ).toThrowError(NotificationsError);
  });
});

describe('buildGroupCallAlertPushPayload', () => {
  const validAlert = {
    callId: 'gcall-1',
    conversationId: 'group-42',
    callType: 'video' as const,
    startedAtMs: 1_790_000_000_000,
  };

  it('builds a zero-plaintext groupCallStarted payload with only allowlisted opaque fields', () => {
    expect(buildGroupCallAlertPushPayload(validAlert)).toEqual({
      type: 'groupCallStarted',
      callId: 'gcall-1',
      conversationId: 'group-42',
      callType: 'video',
      startedAtMs: 1_790_000_000_000,
    });
  });

  it.each(['title', 'callerName', 'phone', 'body', 'alert'])(
    'rejects forbidden plaintext field %s with PLAINTEXT_FIELD_REJECTED',
    (forbiddenKey) => {
      const polluted = { ...validAlert, [forbiddenKey]: 'Secret Group' };
      expect(() => buildGroupCallAlertPushPayload(polluted as never)).toThrowError(NotificationsError);
      try {
        buildGroupCallAlertPushPayload(polluted as never);
      } catch (err) {
        expect((err as NotificationsError).code).toBe('PLAINTEXT_FIELD_REJECTED');
      }
    },
  );
});
