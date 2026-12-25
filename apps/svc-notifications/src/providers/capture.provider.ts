import type { Pool } from 'pg';
import type { PushTokenKindString } from '../notifications.errors';
import type { PushPayload } from '../payload';
import type { PushDeliveryProvider, PushSendResult, PushTokenRecord } from './types';

export interface CapturedPushRow {
  deviceId: string;
  tokenKind: PushTokenKindString;
  payloadJson: string;
  createdAtMs: number;
}

/**
 * Local/CI capture provider (`PUSH_PROVIDER=capture`): persists every delivered push
 * in `notifications.captured_pushes` so integration and Playwright e2e tests can inspect them
 * via `ListCapturedPushes(deviceId)`.
 */
export class CapturePushProvider implements PushDeliveryProvider {
  constructor(private readonly pool: Pool) {}

  async send(target: PushTokenRecord, payload: PushPayload): Promise<PushSendResult> {
    await this.pool.query(
      `INSERT INTO notifications.captured_pushes (device_id, token_kind, payload_json)
       VALUES ($1, $2, $3::jsonb)`,
      [target.deviceId, target.tokenKind, JSON.stringify(payload)],
    );
    return { status: 'delivered' };
  }

  async list(deviceId: string): Promise<CapturedPushRow[]> {
    const res = await this.pool.query<{
      device_id: string;
      token_kind: PushTokenKindString;
      payload_json: unknown;
      created_at: Date;
    }>(
      `SELECT device_id, token_kind, payload_json, created_at
       FROM notifications.captured_pushes
       WHERE device_id = $1
       ORDER BY id ASC`,
      [deviceId],
    );
    return res.rows.map((r) => ({
      deviceId: r.device_id,
      tokenKind: r.token_kind,
      payloadJson: typeof r.payload_json === 'string' ? r.payload_json : JSON.stringify(r.payload_json),
      createdAtMs: r.created_at.getTime(),
    }));
  }
}
