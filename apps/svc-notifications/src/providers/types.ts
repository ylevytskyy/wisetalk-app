import type { PushPlatformString, PushTokenKindString } from '../notifications.errors';
import type { PushPayload } from '../payload';

export interface PushTokenRecord {
  deviceId: string;
  accountId: string;
  platform: PushPlatformString;
  tokenKind: PushTokenKindString;
  token: string;
  bundleId?: string;
}

export type PushSendResult =
  | { status: 'delivered' }
  | { status: 'unregistered' }
  | { status: 'failed'; reason: string };

export interface PushDeliveryProvider {
  send(target: PushTokenRecord, payload: PushPayload): Promise<PushSendResult>;
  close?(): void | Promise<void>;
}
