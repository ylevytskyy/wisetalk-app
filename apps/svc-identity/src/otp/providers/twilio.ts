import type { OtpProvider, SendResult } from '../otp.provider';
import { DEFAULT_TIMEOUT_MS, post, REJECTED, smsText, UNAVAILABLE } from './http';

export interface TwilioConfig {
  baseUrl?: string;
  accountSid: string;
  authToken: string;
  /** Sender number (E.164) or alphanumeric id. */
  from: string;
  timeoutMs?: number;
}

/** Twilio Messages create: form POST, basic auth, 201 on success. https://www.twilio.com/docs/messaging/api/message-resource */
export class TwilioProvider implements OtpProvider {
  constructor(private readonly config: TwilioConfig) {}

  async send(phone: string, code: string): Promise<SendResult> {
    const { accountSid, authToken, from } = this.config;
    const res = await post(
      `${this.config.baseUrl ?? 'https://api.twilio.com'}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
      {
        headers: {
          authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: phone, From: from, Body: smsText(code) }).toString(),
      },
      this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (res === undefined || res.status >= 500 || res.status === 429) return UNAVAILABLE;
    return res.status === 201 ? { ok: true } : REJECTED;
  }
}
