import type { OtpProvider, SendResult } from '../otp.provider';
import { DEFAULT_TIMEOUT_MS, parseJson, post, UNAVAILABLE } from './http';

export interface TelegramGatewayConfig {
  baseUrl?: string;
  token: string;
  timeoutMs?: number;
}

/**
 * Telegram Gateway `sendVerificationMessage`. Every failure is `unavailable`: a number that is not on Telegram,
 * no balance or a flood limit must all fall through to SMS.
 * Shape: https://core.telegram.org/gateway/api (HTTP 200 with `{ok: true, result}` or `{ok: false, error}`).
 */
export class TelegramGatewayProvider implements OtpProvider {
  constructor(private readonly config: TelegramGatewayConfig) {}

  async send(phone: string, code: string): Promise<SendResult> {
    const res = await post(
      `${this.config.baseUrl ?? 'https://gatewayapi.telegram.org'}/sendVerificationMessage`,
      { headers: { authorization: `Bearer ${this.config.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ phone_number: phone, code }) },
      this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (res === undefined || res.status !== 200) return UNAVAILABLE;
    const body = parseJson(res.text) as { ok?: unknown } | undefined;
    return body?.ok === true ? { ok: true } : UNAVAILABLE;
  }
}
