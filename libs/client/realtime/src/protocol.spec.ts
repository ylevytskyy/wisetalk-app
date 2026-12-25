import { describe, expect, it } from 'vitest';
import { parseServerFrame } from './protocol';

describe('parseServerFrame (group call frames)', () => {
  it('parses call.invite with optional callKind=group and preserves dm compatibility', () => {
    const groupInvite = parseServerFrame(
      JSON.stringify({
        type: 'call.invite',
        callId: 'c1',
        conversationId: 'g1',
        callerDeviceId: 'd1',
        callerAccountId: 'a1',
        callType: 'video',
        callKind: 'group',
        roomName: 'wt-call-c1',
        livekitUrl: 'ws://127.0.0.1:4105',
        livekitToken: 'tok',
        mlsEpoch: 4,
        expiresAtMs: 1_790_000_000_000,
      }),
    );
    expect(groupInvite).toMatchObject({ type: 'call.invite', callKind: 'group', callId: 'c1' });

    const dmInvite = parseServerFrame(
      JSON.stringify({
        type: 'call.invite',
        callId: 'c2',
        conversationId: 'dm1',
        callerDeviceId: 'd1',
        callerAccountId: 'a1',
        callType: 'audio',
        roomName: 'wt-call-c2',
        livekitUrl: 'ws://127.0.0.1:4105',
        livekitToken: 'tok',
        mlsEpoch: 1,
        expiresAtMs: 1_790_000_000_000,
      }),
    );
    expect(dmInvite).not.toBeNull();
    expect(dmInvite && 'callKind' in dmInvite ? dmInvite.callKind : undefined).toBeUndefined();
  });

  it('parses call.started, call.participant_joined, call.participant_left, and call.ended with conversationId', () => {
    expect(
      parseServerFrame(
        JSON.stringify({
          type: 'call.started',
          callId: 'c1',
          conversationId: 'g1',
          callType: 'video',
          startedAtMs: 1000,
          participantCount: 1,
        }),
      ),
    ).toEqual({
      type: 'call.started',
      callId: 'c1',
      conversationId: 'g1',
      callType: 'video',
      startedAtMs: 1000,
      participantCount: 1,
    });

    expect(
      parseServerFrame(
        JSON.stringify({
          type: 'call.participant_joined',
          callId: 'c1',
          conversationId: 'g1',
          accountId: 'a2',
          deviceId: 'd2',
          joinedAtMs: 2000,
          participantCount: 2,
        }),
      ),
    ).toEqual({
      type: 'call.participant_joined',
      callId: 'c1',
      conversationId: 'g1',
      accountId: 'a2',
      deviceId: 'd2',
      joinedAtMs: 2000,
      participantCount: 2,
    });

    expect(
      parseServerFrame(
        JSON.stringify({
          type: 'call.participant_left',
          callId: 'c1',
          conversationId: 'g1',
          accountId: 'a2',
          deviceId: 'd2',
          reason: 'evicted',
          participantCount: 1,
        }),
      ),
    ).toEqual({
      type: 'call.participant_left',
      callId: 'c1',
      conversationId: 'g1',
      accountId: 'a2',
      deviceId: 'd2',
      reason: 'evicted',
      participantCount: 1,
    });

    expect(
      parseServerFrame(
        JSON.stringify({
          type: 'call.ended',
          callId: 'c1',
          conversationId: 'g1',
          reason: 'completed',
        }),
      ),
    ).toEqual({
      type: 'call.ended',
      callId: 'c1',
      conversationId: 'g1',
      reason: 'completed',
    });
  });

  it('rejects malformed group call frames', () => {
    expect(parseServerFrame(JSON.stringify({ type: 'call.started', callId: 'c1' }))).toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: 'call.participant_joined', callId: 'c1' }))).toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: 'call.participant_left', callId: 'c1' }))).toBeNull();
  });

  it('keeps a known end cause on call.ended and drops an unknown one', () => {
    expect(
      parseServerFrame(JSON.stringify({ type: 'call.ended', callId: 'call-1', reason: 'completed', cause: 'e2ee_required' })),
    ).toEqual({ type: 'call.ended', callId: 'call-1', reason: 'completed', cause: 'e2ee_required' });
    expect(
      parseServerFrame(JSON.stringify({ type: 'call.ended', callId: 'call-1', reason: 'completed', cause: 'bogus' })),
    ).toEqual({ type: 'call.ended', callId: 'call-1', reason: 'completed' });
  });
});
