import { afterEach, describe, expect, it, vi } from 'vitest';
import { sanitizeTracePath } from './http';
import { REDACTED, redact } from './redact';
import { RedactingLogger } from './logger';

describe('redact', () => {
  it('masks the fields phone, otp, ciphertext and key* at the top level', () => {
    const out = redact({ phone: '+380501234567', otp: '123456', ciphertext: 'c2VjcmV0', keyId: 'k-1', keyMaterial: 'AAAA', userId: 'u-1' });

    expect(out).toEqual({ phone: REDACTED, otp: REDACTED, ciphertext: REDACTED, keyId: REDACTED, keyMaterial: REDACTED, userId: 'u-1' });
  });

  it('masks those fields at any depth, inside arrays too, whatever the value type', () => {
    const out = redact({
      request: { user: { Phone: '+380501234567', profile: { otp: 123456 } } },
      items: [{ ciphertext: { bytes: [1, 2, 3] } }, { name: 'ok', key: null }],
    });

    expect(out).toEqual({
      request: { user: { Phone: REDACTED, profile: { otp: REDACTED } } },
      items: [{ ciphertext: REDACTED }, { name: 'ok', key: REDACTED }],
    });
  });

  it('masks a phone number inside free text and keeps the rest of the text', () => {
    expect(redact('login failed for +380501234567 at 10:00')).toBe(`login failed for ${REDACTED} at 10:00`);
    expect(redact('a +380 (50) 123-45-67, b +380671112233.')).toBe(`a ${REDACTED}, b ${REDACTED}.`);
    expect(redact({ nested: ['call +380501234567 now'] })).toEqual({ nested: [`call ${REDACTED} now`] });
  });

  it('masks name=value and "name":"value" pairs for sensitive names inside free text', () => {
    expect(redact('verify otp=123456 ok')).toBe(`verify otp=${REDACTED} ok`);
    expect(redact('body {"phone":"0501234567","text":"hi"}')).toBe(`body {"phone":${REDACTED},"text":"hi"}`);
  });

  it('masks the fields pin, code, token and authorization, and names that contain them as a word at either end', () => {
    const out = redact({
      pin: '730419',
      currentPin: '246810',
      code: '123456',
      verificationCode: '654321',
      token: 't',
      refreshToken: 'r',
      accessToken: 'a',
      authorization: 'Bearer abc.def',
      headers: { Authorization: 'Bearer x', 'x-client-fingerprint': 'f', accept: 'json' },
      statusCode: 500,
      pinned: false,
    });

    expect(out).toEqual({
      pin: REDACTED,
      currentPin: REDACTED,
      code: REDACTED,
      verificationCode: REDACTED,
      token: REDACTED,
      refreshToken: REDACTED,
      accessToken: REDACTED,
      authorization: REDACTED,
      headers: { Authorization: REDACTED, 'x-client-fingerprint': 'f', accept: 'json' },
      // Not secrets: a status code is the number that helps to read a log.
      statusCode: 500,
      pinned: false,
    });
  });

  it('masks pin, code, token and authorization pairs inside free text, and Bearer credentials', () => {
    expect(redact('set pin=730419 ok')).toBe(`set pin=${REDACTED} ok`);
    expect(redact('body {"code":"123456","currentPin":"246810"}')).toBe(`body {"code":${REDACTED},"currentPin":${REDACTED}}`);
    expect(redact('refreshToken: abc123')).toBe(`refreshToken: ${REDACTED}`);
    expect(redact('headers authorization: Bearer abc.def-ghi_jkl ok')).toBe(`headers authorization: ${REDACTED} ok`);
    expect(redact('got Bearer eyJhbGciOi.payload.sig in a message')).toBe(`got ${REDACTED} in a message`);
  });

  it('leaves other values alone and does not change its input', () => {
    const input = { count: 3, ok: true, when: 'Mon 12:30', nested: { phone: 'x' } };
    const snapshot = JSON.parse(JSON.stringify(input));

    expect(redact({ count: 3, ok: true, when: 'Mon 12:30' })).toEqual({ count: 3, ok: true, when: 'Mon 12:30' });
    redact(input);
    expect(input).toEqual(snapshot);
  });

  it('masks the message of an Error, recurses into Error.cause, and survives a circular structure', () => {
    const cause = new Error('inner pollSecret=topsecret123 380501234567');
    const err = redact(new Error('bad number +380501234567', { cause })) as { message: string; cause?: { message: string } };
    const loop: Record<string, unknown> = { phone: 'p', name: 'n' };
    loop.self = loop;

    expect(err.message).toBe(`bad number ${REDACTED}`);
    expect(err.cause?.message).toBe(`inner pollSecret=${REDACTED} ${REDACTED}`);
    expect(redact(loop)).toMatchObject({ phone: REDACTED, name: 'n' });
  });

  it('masks password, secret, cookie, pepper, hmac, credential, sealedManifest, Basic auth, raw JWTs, wt_refresh, and unprefixed UA phones', () => {
    const out = redact({
      password: 'p',
      passwd: 'p2',
      pollSecret: 'sec',
      cookie: 'wt_refresh=abc',
      'set-cookie': 'wt_refresh=def',
      pepper: 'pep',
      hmac: 'hm',
      credential: 'cred',
      sealedManifest: 'cipher',
      note: `Basic dXNlcjpwYXNz ${['eyJhbGciOiJFZERTQSJ9', 'eyJzdWIiOiIxMjM0NTY3OCJ9', 'c2lnbmF0dXJlMTIz'].join('.')} wt_refresh=abc123; 380501234567`,
    });

    expect(out).toEqual({
      password: REDACTED,
      passwd: REDACTED,
      pollSecret: REDACTED,
      cookie: REDACTED,
      'set-cookie': REDACTED,
      pepper: REDACTED,
      hmac: REDACTED,
      credential: REDACTED,
      sealedManifest: REDACTED,
      note: `${REDACTED} ${REDACTED} wt_refresh=${REDACTED}; ${REDACTED}`,
    });
  });

  it('sanitizes group invite tokens out of HTTP trace span paths', () => {
    expect(sanitizeTracePath('/v1/groups/invites/secret-token-123/join?foo=bar')).toBe(`/v1/groups/invites/${REDACTED}/join`);
    expect(sanitizeTracePath('/v1/groups/invites/secret-token-123')).toBe(`/v1/groups/invites/${REDACTED}`);
    expect(sanitizeTracePath('/v1/conversations/abc/messages?limit=10')).toBe('/v1/conversations/abc/messages');
  });
});

describe('RedactingLogger', () => {
  afterEach(() => vi.restoreAllMocks());

  const capture = (): string[] => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (lines.push(String(chunk)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (lines.push(String(chunk)), true));
    return lines;
  };

  it('writes no phone, otp, ciphertext or key value from a message string, an object or an error', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');

    log.log('sent to +380501234567');
    log.log({ phone: 'WT-M1-SENTINEL-a', nested: { otp: 'WT-M1-SENTINEL-b', ciphertext: 'WT-M1-SENTINEL-c', keyPackage: 'WT-M1-SENTINEL-d' } });
    log.warn('otp=WT-M1-SENTINEL-e');
    log.log({ body: { pin: 'WT-M1-SENTINEL-f', code: 'WT-M1-SENTINEL-g' }, authorization: 'Bearer WT-M1-SENTINEL-h' });
    log.log('token=WT-M1-SENTINEL-i Authorization: Basic WT-M1-SENTINEL-j');
    log.error(new Error('boom +380671112233'));
    log.error('failed', 'Error: boom +380671112233\n    at x');

    const out = lines.join('');
    expect(out).toContain(REDACTED);
    expect(out).not.toMatch(/WT-M1-SENTINEL|380501234567|380671112233/);
  });

  it('emits a placeholder instead of throwing for an object nested 20000 levels deep', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');
    const root: Record<string, unknown> = {};
    let node = root;
    for (let i = 0; i < 20_000; i++) node = (node['n'] = {}) as Record<string, unknown>;
    node['note'] = 'WT-M1-SENTINEL-deep';

    expect(() => log.log(root)).not.toThrow();

    const out = lines.join('');
    expect(out).toContain('[UNREDACTABLE]');
    expect(out).not.toContain('WT-M1-SENTINEL');
  });

  it('emits a placeholder instead of throwing for an object with a throwing getter', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');
    const input = { ok: 'WT-M1-SENTINEL-getter', get boom(): string { throw new Error('getter'); } };

    expect(() => log.log(input)).not.toThrow();

    const out = lines.join('');
    expect(out).toContain('[UNREDACTABLE]');
    expect(out).not.toContain('WT-M1-SENTINEL');
  });

  it('emits a placeholder instead of throwing for a value whose toString throws', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');
    class Bad { toString(): string { throw new Error('toString'); } }
    const input = [new Bad(), 'WT-M1-SENTINEL-tostring'];

    expect(() => log.log(input)).not.toThrow();

    const out = lines.join('');
    expect(out).toContain('[UNREDACTABLE]');
    expect(out).not.toContain('WT-M1-SENTINEL');
  });

  it('emits a placeholder instead of throwing for a revoked Proxy', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');
    const { proxy, revoke } = Proxy.revocable({ a: 'WT-M1-SENTINEL-proxy' }, {});
    revoke();
    const input = proxy;

    expect(() => log.log(input)).not.toThrow();

    const out = lines.join('');
    expect(out).toContain('[UNREDACTABLE]');
    expect(out).not.toContain('WT-M1-SENTINEL');
  });

  it('emits a placeholder instead of throwing for an Error whose stack is not a string', () => {
    const lines = capture();
    const log = new RedactingLogger('spec');
    const err = new Error('WT-M1-SENTINEL-stack');
    Object.defineProperty(err, 'stack', { value: { frames: 1 } });
    const input = err;

    expect(() => log.log(input)).not.toThrow();

    const out = lines.join('');
    expect(out).toContain('[UNREDACTABLE]');
    expect(out).not.toContain('WT-M1-SENTINEL');
  });
});
