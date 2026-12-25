import { generateKeyPairSync, sign } from 'node:crypto';
import { Controller, Get, Req, UseGuards, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';

const pair = () => generateKeyPairSync('ed25519');
const pem = (k: ReturnType<typeof pair>) => ({ priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), pub: k.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
const KEY = pem(pair());
const ids = { accountId: '11111111-1111-4111-8111-111111111111', deviceId: '22222222-2222-4222-8222-222222222222' };
const signer = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: KEY.priv });

@Controller('t')
class ProbeController {
  @Get('me')
  @UseGuards(AuthGuard)
  me(@Req() req: AuthenticatedRequest) {
    return req.auth;
  }
}

describe('AuthGuard', () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(config: Partial<EdgeConfig> = { sessionPublicKeys: { 'sess-1': KEY.pub } }): Promise<string> {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [AuthGuard, { provide: EDGE_CONFIG, useValue: { echoGrpcAddress: '127.0.0.1:1', ...config } }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }
  const get = (url: string, authorization?: string) => fetch(`${url}/t/me`, { headers: authorization === undefined ? {} : { authorization } });

  it('lets a valid access token through and hands the Account and Device to the route', async () => {
    const url = await start();

    const res = await get(url, `Bearer ${signer(ids).token}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ids);
  });

  it('answers 401 to a token whose payload was tampered with', async () => {
    const url = await start();
    const [h, , s] = signer(ids).token.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ iss: 'svc-identity', sub: 'someone-else', did: ids.deviceId, iat: 1, exp: 4_000_000_000 })).toString('base64url')}.${s}`;

    const res = await get(url, `Bearer ${forged}`);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('answers 401 to an expired token', async () => {
    const url = await start();
    const { token } = signer(ids, Date.now() - 16 * 60 * 1000);

    expect((await get(url, `Bearer ${token}`)).status).toBe(401);
  });

  it('answers 401 to a token signed by a key edge does not trust', async () => {
    const url = await start();
    const other = createAccessTokenSigner({ kid: 'sess-1', privateKeyPem: pem(pair()).priv });

    expect((await get(url, `Bearer ${other(ids).token}`)).status).toBe(401);
  });

  it('answers 401 to a missing, non-Bearer or empty Authorization header', async () => {
    const url = await start();

    expect((await get(url)).status).toBe(401);
    expect((await get(url, signer(ids).token)).status).toBe(401);
    expect((await get(url, 'Bearer ')).status).toBe(401);
    expect((await get(url, 'Basic abc')).status).toBe(401);
  });

  it('answers 401 to every token when edge has no session public keys', async () => {
    const url = await start({});

    expect((await get(url, `Bearer ${signer(ids).token}`)).status).toBe(401);
  });

  it('answers 401 to an internal-service token, which uses other keys and claims', async () => {
    const url = await start();
    const internal = pair();
    const data = `${Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: 'sess-1' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: 'edge', aud: 'svc-identity', iat: 1, exp: 4_000_000_000 })).toString('base64url')}`;
    const token = `${data}.${sign(null, Buffer.from(data), internal.privateKey).toString('base64url')}`;

    expect((await get(url, `Bearer ${token}`)).status).toBe(401);
  });
});
