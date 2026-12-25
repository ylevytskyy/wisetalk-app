export type SendResult = { ok: true } | { ok: false; reason: 'unavailable' | 'rejected' };

/** Delivers a one-time code to a phone number (Telegram, SMS or the dev sink). Implementations must never log the number or the code. */
export interface OtpProvider {
  send(phone: string, code: string): Promise<SendResult>;
}
