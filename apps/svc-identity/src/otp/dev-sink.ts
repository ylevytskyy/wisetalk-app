/** Injection token of the sink; provided (as `undefined`) when DEV_OTP_SINK is off, so the Peek method stays unimplemented. */
export const DEV_OTP_SINK = Symbol('DEV_OTP_SINK');

/** Where the dev provider leaves codes: the latest code per number, in memory only. */
export class DevOtpSink {
  private readonly codes = new Map<string, string>();

  put(phone: string, code: string): void {
    this.codes.set(phone, code);
  }

  peek(phone: string): string | undefined {
    return this.codes.get(phone);
  }
}
