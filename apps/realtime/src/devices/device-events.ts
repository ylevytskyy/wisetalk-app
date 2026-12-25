const ALLOWED_DEVICE_TYPES = new Set(['device.linked', 'device.history_ready', 'device.revoked']);

/** Valkey pub/sub channel for per-Device multi-device lifecycle frames. */
export const deviceChannel = (deviceId: string): string => `device:${deviceId}`;

/** Valkey pub/sub channel that triggers immediate WS disconnect (`4401`) for a revoked Device. */
export const revokedChannel = (deviceId: string): string => `revoked:${deviceId}`;

/**
 * Valkey key marking a recently revoked Device so `WsAuthService` and `edge` `AuthGuard`
 * reject still-unexpired access JWTs immediately (16 min TTL > 15 min access JWT TTL).
 */
export const revokedDeviceKey = (deviceId: string): string => `revoked:device:${deviceId}`;

export const REVOKED_DEVICE_TTL_SECONDS = 16 * 60;

export interface DevicePubSubFrame {
  type: string;
  [key: string]: unknown;
}

export interface RevokedPubSubMessage {
  reason: string;
}

/**
 * Parses and validates a JSON frame published on `device:<deviceId>`.
 * Only allowlisted `device.*` frame types are forwarded to clients.
 */
export function parseDevicePubSubFrame(raw: string): DevicePubSubFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const frame = parsed as Record<string, unknown>;
  const type = frame['type'];
  if (typeof type !== 'string' || !ALLOWED_DEVICE_TYPES.has(type)) return null;
  return frame as DevicePubSubFrame;
}

/** Parses a JSON revocation notification published on `revoked:<deviceId>`. */
export function parseRevokedPubSubMessage(raw: string): RevokedPubSubMessage {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed['reason'] === 'string' && parsed['reason'].length > 0) {
      return { reason: parsed['reason'] };
    }
  } catch {
    // Fallback to default reason.
  }
  return { reason: 'DEVICE_REVOKED' };
}
