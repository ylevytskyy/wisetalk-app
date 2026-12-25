import type { OtpProvider, SendResult } from './otp.provider';
import type { DevOtpSink } from './dev-sink';

/** Writes the code to the sink and nowhere else (not to logs, not to the network). */
export class DevOtpProvider implements OtpProvider {
  constructor(private readonly sink: DevOtpSink) {}

  async send(phone: string, code: string): Promise<SendResult> {
    this.sink.put(phone, code);
    return { ok: true };
  }
}
