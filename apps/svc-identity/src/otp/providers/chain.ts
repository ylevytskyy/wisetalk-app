import type { OtpProvider, SendResult } from '../otp.provider';

/** Tries providers one after another (never in parallel) and stops at the first success. A throwing provider counts as unavailable. */
export class ProviderChain implements OtpProvider {
  constructor(private readonly providers: OtpProvider[]) {}

  async send(phone: string, code: string): Promise<SendResult> {
    let sawUnavailable = this.providers.length === 0;
    for (const provider of this.providers) {
      let result: SendResult;
      try {
        result = await provider.send(phone, code);
      } catch {
        result = { ok: false, reason: 'unavailable' };
      }
      if (result.ok) return result;
      if (result.reason === 'unavailable') sawUnavailable = true;
    }
    return { ok: false, reason: sawUnavailable ? 'unavailable' : 'rejected' };
  }
}
