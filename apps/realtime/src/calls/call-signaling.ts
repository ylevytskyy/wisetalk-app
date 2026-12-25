export const callChannel = (deviceId: string): string => `call:${deviceId}`;

const ALLOWED_CALL_FRAME_TYPES = new Set([
  'call.invite',
  'call.ringing',
  'call.accepted',
  'call.ended',
  'call.started',
  'call.participant_joined',
  'call.participant_left',
]);

/**
 * Validates that an internal Valkey pub/sub payload on `call:<deviceId>` is a JSON object
 * carrying one of the allowlisted server->client call signaling frame types.
 */
export function parseCallPubSubFrame(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const frame = parsed as Record<string, unknown>;
  if (typeof frame['type'] !== 'string' || !ALLOWED_CALL_FRAME_TYPES.has(frame['type'])) {
    return null;
  }
  return frame;
}
