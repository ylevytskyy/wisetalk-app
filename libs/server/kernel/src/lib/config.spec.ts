import { describe, expect, it } from 'vitest';
import { devOtpSinkEnabled, loadInternalAuthConfig, loadSessionPublicKeys, loadSessionSigningKey } from './config';

describe('loadInternalAuthConfig', () => {
  const pub = '-----BEGIN PUBLIC KEY-----\\nAAAA\\n-----END PUBLIC KEY-----\n';

  it('reads issuer, kid, signing key and the public keys by kid, restoring PEM newlines', () => {
    const cfg = loadInternalAuthConfig(
      {
        INTERNAL_AUTH_KID: 'edge-1',
        INTERNAL_AUTH_SIGNING_KEY: 'line1\\nline2',
        INTERNAL_AUTH_PUBLIC_KEYS: JSON.stringify({ 'edge-1': pub }),
      },
      'edge',
    );

    expect(cfg).toEqual({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: 'line1\nline2',
      publicKeysPem: { 'edge-1': pub.replaceAll('\\n', '\n') },
    });
  });

  it('allows a verify-only service to omit the signing key', () => {
    const cfg = loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: '{"edge-1":"k"}' }, 'svc-identity');

    expect(cfg.privateKeyPem).toBeUndefined();
  });

  it('throws naming the variable when the public keys are missing, never echoing a value', () => {
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_SIGNING_KEY: 'secret-bytes' }, 'edge')).toThrow('INTERNAL_AUTH_PUBLIC_KEYS');
  });

  it('throws without echoing the value when the public keys are not a JSON object of strings', () => {
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: '["secret-bytes"]' }, 'edge')).toThrow(/INTERNAL_AUTH_PUBLIC_KEYS/);
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: '["secret-bytes"]' }, 'edge')).not.toThrow(/secret-bytes/);
  });

  it('requires a kid when a signing key is set', () => {
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_SIGNING_KEY: 'k', INTERNAL_AUTH_PUBLIC_KEYS: '{"a":"k"}' }, 'edge')).toThrow('INTERNAL_AUTH_KID');
  });
});

describe('session key config (SESSION_*, separate from INTERNAL_AUTH_*)', () => {
  it('reads the signing key and its kid, restoring PEM newlines', () => {
    expect(loadSessionSigningKey({ SESSION_SIGNING_KEY: 'a\\nb', SESSION_KID: 's-1' })).toEqual({ kid: 's-1', privateKeyPem: 'a\nb' });
  });

  it('ignores INTERNAL_AUTH_* so a service key never doubles as a session key', () => {
    expect(() => loadSessionSigningKey({ INTERNAL_AUTH_SIGNING_KEY: 'k', INTERNAL_AUTH_KID: 'x' })).toThrow('SESSION_SIGNING_KEY');
    expect(loadSessionPublicKeys({ INTERNAL_AUTH_PUBLIC_KEYS: '{"a":"k"}' })).toBeUndefined();
  });

  it('requires a kid with the signing key', () => {
    expect(() => loadSessionSigningKey({ SESSION_SIGNING_KEY: 'k' })).toThrow('SESSION_KID');
  });

  it('reads the public keys by kid, or undefined when unset', () => {
    expect(loadSessionPublicKeys({ SESSION_PUBLIC_KEYS: '{"s-1":"x\\ny"}' })).toEqual({ 's-1': 'x\ny' });
    expect(loadSessionPublicKeys({})).toBeUndefined();
  });

  it('throws without echoing the value when the public keys are not a JSON object of strings', () => {
    expect(() => loadSessionPublicKeys({ SESSION_PUBLIC_KEYS: '["secret-bytes"]' })).toThrow(/SESSION_PUBLIC_KEYS/);
    expect(() => loadSessionPublicKeys({ SESSION_PUBLIC_KEYS: '["secret-bytes"]' })).not.toThrow(/secret-bytes/);
  });
});

describe('loadInternalAuthConfig with requireSigningKey (a service that calls others)', () => {
  const keys = JSON.stringify({ 'edge-1': '-----BEGIN PUBLIC KEY-----\\nAAAA\\n-----END PUBLIC KEY-----\n' });

  it('refuses public keys without a signing key, naming the variable', () => {
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: keys }, 'edge', { requireSigningKey: true })).toThrow(/INTERNAL_AUTH_SIGNING_KEY/);
  });

  it('refuses a signing key without its kid', () => {
    expect(() => loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: keys, INTERNAL_AUTH_SIGNING_KEY: 'k' }, 'edge', { requireSigningKey: true })).toThrow(/INTERNAL_AUTH_KID/);
  });

  it('accepts the full set, and a verify-only config stays valid without the option', () => {
    expect(loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: keys, INTERNAL_AUTH_SIGNING_KEY: 'k', INTERNAL_AUTH_KID: 'edge-1' }, 'edge', { requireSigningKey: true })).toMatchObject({ kid: 'edge-1' });
    expect(loadInternalAuthConfig({ INTERNAL_AUTH_PUBLIC_KEYS: keys }, 'svc-keys')).toMatchObject({ kid: '' });
  });
});

describe('devOtpSinkEnabled', () => {
  it('is on only for DEV_OTP_SINK=1', () => {
    expect(devOtpSinkEnabled({ DEV_OTP_SINK: '1' })).toBe(true);
    expect(devOtpSinkEnabled({ DEV_OTP_SINK: '1', NODE_ENV: 'test' })).toBe(true);
    expect(devOtpSinkEnabled({})).toBe(false);
    expect(devOtpSinkEnabled({ DEV_OTP_SINK: '0', NODE_ENV: 'production' })).toBe(false);
    expect(devOtpSinkEnabled({ NODE_ENV: 'production' })).toBe(false);
  });

  it('refuses to start when NODE_ENV=production: the sink hands out codes without sending them', () => {
    expect(() => devOtpSinkEnabled({ DEV_OTP_SINK: '1', NODE_ENV: 'production' })).toThrow(/DEV_OTP_SINK/);
  });
});
