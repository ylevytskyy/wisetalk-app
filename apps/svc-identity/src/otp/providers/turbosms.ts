import type { OtpProvider, SendResult } from '../otp.provider';
import { DEFAULT_TIMEOUT_MS, parseJson, post, REJECTED, smsText, UNAVAILABLE } from './http';

export interface TurboSmsConfig {
  baseUrl?: string;
  token: string;
  /** Alphanumeric sender name; must be activated in the TurboSMS account. */
  sender: string;
  timeoutMs?: number;
}

/** 0 = processed; 800/801 = accepted/sent. https://turbosms.ua/api.html */
const OK_CODES = new Set([0, 800, 801]);

interface TurboReply {
  response_code?: unknown;
  response_result?: Array<{ response_code?: unknown }> | null;
}

/** TurboSMS `message/send.json`. Recipients are digits without `+`. 5xx and network failures are `unavailable`; an API-level error code is `rejected`. */
export class TurboSmsProvider implements OtpProvider {
  constructor(private readonly config: TurboSmsConfig) {}

  async send(phone: string, code: string): Promise<SendResult> {
    const res = await post(
      `${this.config.baseUrl ?? 'https://api.turbosms.ua'}/message/send.json`,
      {
        headers: { authorization: `Bearer ${this.config.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ recipients: [phone.replace(/^\+/, '')], sms: { sender: this.config.sender, text: smsText(code) } }),
      },
      this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (res === undefined || res.status >= 500 || res.status === 429) return UNAVAILABLE;
    const body = parseJson(res.text) as TurboReply | undefined;
    if (body === undefined || typeof body !== 'object' || body === null || !OK_CODES.has(body.response_code as number)) return REJECTED;
    const results = body.response_result;
    if (!Array.isArray(results) || results.length === 0) return REJECTED;
    return results.every((r) => OK_CODES.has(r.response_code as number)) ? { ok: true } : REJECTED;
  }
}
