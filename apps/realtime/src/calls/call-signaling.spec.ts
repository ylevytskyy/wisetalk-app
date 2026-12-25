import { describe, expect, it } from 'vitest';
import { callChannel, parseCallPubSubFrame } from './call-signaling';

describe('call-signaling', () => {
  it('formats call:<deviceId> Valkey channels', () => {
    expect(callChannel('dev-1')).toBe('call:dev-1');
  });

  it.each([
    'call.invite',
    'call.ringing',
    'call.accepted',
    'call.ended',
    'call.started',
    'call.participant_joined',
    'call.participant_left',
  ])('accepts allowlisted frame type %s', (type) => {
    const frame = parseCallPubSubFrame(JSON.stringify({ type, callId: 'c1' }));
    expect(frame).toEqual({ type, callId: 'c1' });
  });

  it('drops unknown frame types and malformed JSON', () => {
    expect(parseCallPubSubFrame(JSON.stringify({ type: 'call.unknown', callId: 'c1' }))).toBeNull();
    expect(parseCallPubSubFrame('not-json')).toBeNull();
    expect(parseCallPubSubFrame('[]')).toBeNull();
  });
});
