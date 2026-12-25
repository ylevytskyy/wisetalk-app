import { afterEach, describe, expect, it } from 'vitest';
import { startMock, type MockReply } from './mock-http';
import { TelegramGatewayProvider } from './telegram';
import { TurboSmsProvider } from './turbosms';
import { TwilioProvider } from './twilio';

const PHONE = '+380501234567';
const CODE = '482913';
const stops: Array<() => Promise<void>> = [];
async function mock(reply: MockReply | Parameters<typeof startMock>[0]) {
  const m = await startMock(reply);
  stops.push(m.stop);
  return m;
}
afterEach(async () => {
  await Promise.all(stops.splice(0).map((s) => s()));
});
const json = (status: number, body: unknown): MockReply => ({ status, body: JSON.stringify(body) });

describe('TelegramGatewayProvider', () => {
  const make = (baseUrl: string) => new TelegramGatewayProvider({ baseUrl, token: 'tg-secret', timeoutMs: 300 });

  it('posts sendVerificationMessage with bearer token, phone and code, and maps ok:true to success', async () => {
    const m = await mock(json(200, { ok: true, result: { request_id: 'r1' } }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: true });
    const r = m.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/sendVerificationMessage');
    expect(r.headers['authorization']).toBe('Bearer tg-secret');
    expect(JSON.parse(r.body)).toEqual({ phone_number: PHONE, code: CODE });
  });

  it('maps ok:false (number not on Telegram, balance, flood) to unavailable so the chain falls through', async () => {
    const m = await mock(json(200, { ok: false, error: 'PHONE_NUMBER_NOT_OCCUPIED' }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('maps an HTTP 500 to unavailable', async () => {
    const m = await mock({ status: 500, body: 'oops' });
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('maps a timeout to unavailable', async () => {
    const m = await mock({ status: 200, body: '{"ok":true}', delayMs: 1000 });
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('maps a refused connection to unavailable', async () => {
    const m = await mock({ status: 200 });
    const url = m.baseUrl;
    await m.stop();
    expect(await make(url).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('maps a non-JSON body to unavailable', async () => {
    const m = await mock({ status: 200, body: '<html>' });
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('TurboSmsProvider', () => {
  const make = (baseUrl: string) => new TurboSmsProvider({ baseUrl, token: 'ts-secret', sender: 'WiseTalk', timeoutMs: 300 });
  const okBody = { response_code: 0, response_status: 'OK', response_result: [{ phone: '380501234567', response_code: 0, message_id: 'm1', response_status: 'OK' }] };

  it('posts message/send.json with bearer token, digits-only recipient, sender and a text containing the code', async () => {
    const m = await mock(json(200, okBody));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: true });
    const r = m.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/message/send.json');
    expect(r.headers['authorization']).toBe('Bearer ts-secret');
    const body = JSON.parse(r.body) as { recipients: string[]; sms: { sender: string; text: string } };
    expect(body.recipients).toEqual(['380501234567']);
    expect(body.sms.sender).toBe('WiseTalk');
    expect(body.sms.text).toContain(CODE);
  });

  it('maps a per-recipient failure under a top-level success to rejected', async () => {
    const m = await mock(json(200, { ...okBody, response_result: [{ phone: '380501234567', response_code: 105, response_status: 'BAD' }] }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'rejected' });
  });

  it('maps a top-level error code (bad token, no balance) to rejected', async () => {
    const m = await mock(json(200, { response_code: 103, response_status: 'WRONG_AUTH', response_result: null }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'rejected' });
  });

  it('maps HTTP 503 and timeouts to unavailable', async () => {
    const down = await mock({ status: 503 });
    expect(await make(down.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
    const slow = await mock({ status: 200, body: JSON.stringify(okBody), delayMs: 1000 });
    expect(await make(slow.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('TwilioProvider', () => {
  const make = (baseUrl: string) => new TwilioProvider({ baseUrl, accountSid: 'ACtest', authToken: 'tw-secret', from: '+15005550006', timeoutMs: 300 });

  it('posts a form to Accounts/{sid}/Messages.json with basic auth and maps 201 to success', async () => {
    const m = await mock(json(201, { sid: 'SM1', status: 'queued', error_code: null }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: true });
    const r = m.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/2010-04-01/Accounts/ACtest/Messages.json');
    expect(r.headers['authorization']).toBe(`Basic ${Buffer.from('ACtest:tw-secret').toString('base64')}`);
    expect(r.headers['content-type']).toContain('application/x-www-form-urlencoded');
    const form = new URLSearchParams(r.body);
    expect(form.get('To')).toBe(PHONE);
    expect(form.get('From')).toBe('+15005550006');
    expect(form.get('Body')).toContain(CODE);
  });

  it('maps a 400 error body to rejected', async () => {
    const m = await mock(json(400, { code: 21211, message: 'invalid To', status: 400 }));
    expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'rejected' });
  });

  it('maps 429, 503 and timeouts to unavailable', async () => {
    for (const status of [429, 503]) {
      const m = await mock({ status });
      expect(await make(m.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
    }
    const slow = await mock({ status: 201, body: '{}', delayMs: 1000 });
    expect(await make(slow.baseUrl).send(PHONE, CODE)).toEqual({ ok: false, reason: 'unavailable' });
  });
});
