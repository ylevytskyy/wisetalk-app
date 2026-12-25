import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL_SECONDS, createAccessTokenSigner, createAccessTokenVerifier } from './session-token';

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKey };
};
const A = pair();
const OTHER = pair();
const ids = { accountId: '11111111-1111-4111-8111-111111111111', deviceId: '22222222-2222-4222-8222-222222222222' };
const T0 = Date.UTC(2026, 9, 6, 12, 0, 0);
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: A.privatePem });
const verifier = createAccessTokenVerifier({ 'sess-1': A.publicPem });
const part = (token: string, i: number) => JSON.parse(Buffer.from(token.split('.')[i]!, 'base64url').toString()) as Record<string, unknown>;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A token with chosen header and claims, signed with `key` (the shapes the real signer never produces). */
const forge = (header: object, claims: object, key = A.privateKey) => {
  const data = `${b64(header)}.${b64(claims)}`;
  return `${data}.${sign(null, Buffer.from(data), key).toString('base64url')}`;
};
const goodHeader = { alg: 'EdDSA', typ: 'at+jwt', kid: 'sess-1' };
const goodClaims = { iss: 'svc-identity', sub: ids.accountId, did: ids.deviceId, iat: T0 / 1000, exp: T0 / 1000 + 900 };

describe('access token', () => {
  it('carries kid, sub = accountId, did = deviceId and lives 15 minutes', () => {
    const { token, expiresAt } = signer(ids, T0);

    expect(part(token, 0)).toEqual({ alg: 'EdDSA', typ: 'at+jwt', kid: 'sess-1' });
    expect(part(token, 1)).toMatchObject({ sub: ids.accountId, did: ids.deviceId, iat: T0 / 1000, exp: T0 / 1000 + 900 });
    expect(ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(expiresAt).toBe(T0 / 1000 + 900);
  });

  it('verifies for the holder of the kid public key', () => {
    expect(verifier(signer(ids, T0).token, T0 + 1000)).toEqual({ ...ids, exp: T0 / 1000 + 900 });
  });

  it('refuses a token whose payload was changed after signing', () => {
    const [h, , s] = signer(ids, T0).token.split('.');
    const forged = `${h}.${b64({ ...goodClaims, sub: '33333333-3333-4333-8333-333333333333' })}.${s}`;

    expect(verifier(forged, T0)).toBeUndefined();
  });

  it('refuses a token signed by another key under the same kid', () => {
    expect(verifier(forge(goodHeader, goodClaims, OTHER.privateKey), T0)).toBeUndefined();
  });

  it('refuses an expired token, also at the exact expiry second', () => {
    const { token } = signer(ids, T0);

    expect(verifier(token, T0 + 899_000)).toBeDefined();
    expect(verifier(token, T0 + 900_000)).toBeUndefined();
    expect(verifier(token, T0 + 3_600_000)).toBeUndefined();
  });

  it('refuses a token whose kid is unknown', () => {
    expect(verifier(forge({ ...goodHeader, kid: 'sess-9' }, goodClaims), T0)).toBeUndefined();
  });

  it.each([
    ['an algorithm other than EdDSA, even with a good Ed25519 signature', forge({ ...goodHeader, alg: 'ES256' }, goodClaims)],
    ['alg none', 'none-token'],
    ['a wrong typ (an internal-service JWT shape)', forge({ ...goodHeader, typ: 'JWT' }, goodClaims)],
    ['a missing did', forge(goodHeader, { ...goodClaims, did: undefined })],
    ['a non-numeric exp', forge(goodHeader, { ...goodClaims, exp: 'soon' })],
    ['a lifetime above 15 minutes', forge(goodHeader, { ...goodClaims, exp: goodClaims.exp + 1 })],
    ['exp <= iat (zero/negative lifetime)', forge(goodHeader, { ...goodClaims, exp: goodClaims.iat })],
    ['a foreign issuer', forge(goodHeader, { ...goodClaims, iss: 'someone' })],
    ['garbage', 'a.b'],
    ['an empty string', ''],
  ])('refuses %s', (_why, token) => {
    expect(verifier(token, T0)).toBeUndefined();
  });

  it('refuses an HS256 token whose secret is the public key (algorithm confusion)', () => {
    const data = `${b64({ ...goodHeader, alg: 'HS256' })}.${b64(goodClaims)}`;
    const mac = createHmac('sha256', A.publicPem).update(data).digest('base64url');

    expect(verifier(`${data}.${mac}`, T0)).toBeUndefined();
  });
});
