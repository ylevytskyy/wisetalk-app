import type { SendResult } from '../otp.provider';

export const UNAVAILABLE: SendResult = { ok: false, reason: 'unavailable' };
export const REJECTED: SendResult = { ok: false, reason: 'rejected' };
export const DEFAULT_TIMEOUT_MS = 5_000;

/** One HTTP call with a deadline. Network errors and timeouts resolve to `undefined` (no detail kept: URLs and bodies may carry the number or the code). */
export async function post(url: string, init: { headers: Record<string, string>; body: string }, timeoutMs: number): Promise<{ status: number; text: string } | undefined> {
  try {
    const res = await fetch(url, { method: 'POST', headers: init.headers, body: init.body, signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, text: await res.text() };
  } catch {
    return undefined;
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Message text of the SMS adapters. */
export function smsText(code: string): string {
  return `WiseTalk code: ${code}`;
}
