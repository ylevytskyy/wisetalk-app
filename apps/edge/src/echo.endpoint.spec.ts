import * as grpc from '@grpc/grpc-js';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { EchoServiceService, type CreateEchoRequest } from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from './edge.app';

const JSON_HEADERS = { 'content-type': 'application/json' };

// AC-6 (edge half): real HTTP in, real gRPC transport out. The fake below stands in for svc-echo
// only at the far end of the wire; edge's own client and the transport are the real ones.
describe('POST /v1/echo', () => {
  let app: INestApplication | undefined;
  let upstream: GrpcServerHost | undefined;

  afterEach(async () => {
    await app?.close();
    await upstream?.stop();
    app = upstream = undefined;
  });

  async function startEdge(echoAddress: string): Promise<string> {
    app = await createEdge({ echoGrpcAddress: echoAddress }, { logger: false });
    await app.listen(0, '127.0.0.1');
    return await app.getUrl();
  }

  async function startUpstream(onCreate: (req: CreateEchoRequest) => Promise<{ id: string }>): Promise<string> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0' });
    upstream.addService(EchoServiceService, { createEcho: unary(onCreate) });
    return `127.0.0.1:${await upstream.start()}`;
  }

  it('forwards the text over gRPC and answers with the id svc-echo returned', async () => {
    const seen: string[] = [];
    const address = await startUpstream(async (req) => {
      seen.push(req.text);
      return { id: '7d1c4f54-0000-4000-8000-000000000001' };
    });
    const url = await startEdge(address);

    // Same shape as the gate's curl: JSON body with an explicit application/json content type.
    const res = await fetch(`${url}/v1/echo`, { method: 'POST', headers: JSON_HEADERS, body: '{"text":"WT-M1-SENTINEL"}' });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: '7d1c4f54-0000-4000-8000-000000000001' });
    expect(seen).toEqual(['WT-M1-SENTINEL']);
  });

  it('answers 503, not 200, when svc-echo is unreachable', async () => {
    // Reserve a port, then free it so nothing listens there.
    const probe = new GrpcServerHost({ address: '127.0.0.1:0' });
    const deadAddress = `127.0.0.1:${await probe.start()}`;
    await probe.stop();
    const url = await startEdge(deadAddress);

    const res = await fetch(`${url}/v1/echo`, { method: 'POST', headers: JSON_HEADERS, body: '{"text":"x"}' });

    expect(res.status).toBe(503);
  });

  it.each(['{}', '{"text":""}', '{"text":5}', 'not json', '{"text":"a\\u0000b"}'])('answers 400 for body %s without calling svc-echo', async (body) => {
    let calls = 0;
    const address = await startUpstream(async () => {
      calls++;
      return { id: 'x' };
    });
    const url = await startEdge(address);

    const res = await fetch(`${url}/v1/echo`, { method: 'POST', headers: JSON_HEADERS, body });

    expect(res.status).toBe(400);
    expect(calls).toBe(0);
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded'])('answers 415 for content-type %s without calling svc-echo', async (type) => {
    let calls = 0;
    const address = await startUpstream(async () => {
      calls++;
      return { id: 'x' };
    });
    const url = await startEdge(address);

    const res = await fetch(`${url}/v1/echo`, { method: 'POST', headers: { 'content-type': type }, body: '{"text":"x"}' });

    expect(res.status).toBe(415);
    expect(calls).toBe(0);
  });

  it('passes through the status svc-echo chose, without its message', async () => {
    const address = await startUpstream(async () => {
      throw new GrpcError(grpc.status.INVALID_ARGUMENT, 'secret internal detail');
    });
    const url = await startEdge(address);

    const res = await fetch(`${url}/v1/echo`, { method: 'POST', headers: JSON_HEADERS, body: '{"text":"x"}' });

    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('secret internal detail');
  });
});
