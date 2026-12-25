export type NotificationsErrorCode = 'INVALID_REQUEST' | 'PLAINTEXT_FIELD_REJECTED' | 'CAPTURE_DISABLED';

export type PushPlatformString = 'ios' | 'android' | 'web';
export type PushTokenKindString = 'apns_voip' | 'apns_alert' | 'fcm';
export type VoipPushKindString = 'invite' | 'cancel';
export type VoipCallTypeString = 'audio' | 'video';

export class NotificationsError extends Error {
  constructor(readonly code: NotificationsErrorCode) {
    super(code);
    this.name = 'NotificationsError';
  }
}
