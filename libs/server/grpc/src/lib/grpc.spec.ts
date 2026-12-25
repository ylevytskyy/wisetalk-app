import * as grpc from '@grpc/grpc-js';
import { afterEach, describe, expect, it } from 'vitest';
import { GrpcError, GrpcServerHost, unary } from './server';
import { callUnary } from './client';
import { service as healthService } from 'grpc-health-check';

// A hand-written JSON service definition keeps this lib independent of any contract.
interface Ping { msg: string }
const json = {
  serialize: (v: unknown) => Buffer.from(JSON.stringify(v)),
  deserialize: (b: Buffer) => JSON.parse(b.toString()),
};
const pingDef = {
  ping: {
    path: '/test.Ping/Ping',
    requestStream: false,
    responseStream: false,
    requestSerialize: json.serialize,
    requestDeserialize: json.deserialize,
    responseSerialize: json.serialize,
    responseDeserialize: json.deserialize,
  },
} satisfies grpc.ServiceDefinition;
const PingClient = grpc.makeGenericClientConstructor(pingDef, 'Ping');

describe('grpc server host and client', () => {
  let host: GrpcServerHost | undefined;
  afterEach(async () => {
    await host?.stop();
    host = undefined;
  });

  async function startWith(impl: (req: Ping) => Promise<Ping>) {
    host = new GrpcServerHost({ address: '127.0.0.1:0' });
    host.addService(pingDef, { ping: unary(impl) });
    const port = await host.start();
    const client = new PingClient(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
    return client as unknown as grpc.Client & { ping(req: Ping, cb: grpc.requestCallback<Ping>): void };
  }

  it('delivers a unary request to the handler and the response back to the caller', async () => {
    const client = await startWith(async (req) => ({ msg: `pong:${req.msg}` }));

    const res = await callUnary<Ping>((cb) => client.ping({ msg: 'a' }, cb));

    expect(res).toEqual({ msg: 'pong:a' });
    client.close();
  });

  it('maps a GrpcError thrown by the handler to the same status code on the caller', async () => {
    const client = await startWith(async () => {
      throw new GrpcError(grpc.status.NOT_FOUND, 'no such ping');
    });

    await expect(callUnary<Ping>((cb) => client.ping({ msg: 'a' }, cb))).rejects.toMatchObject({
      code: grpc.status.NOT_FOUND,
      details: 'no such ping',
    });
    client.close();
  });

  it('hides the message of an unexpected error behind INTERNAL', async () => {
    const client = await startWith(async () => {
      throw new Error('connect ECONNREFUSED postgres://svc:hunter2@db:5432');
    });

    const err = await callUnary<Ping>((cb) => client.ping({ msg: 'a' }, cb)).catch((e: grpc.ServiceError) => e);

    expect(err).toMatchObject({ code: grpc.status.INTERNAL, details: 'Internal error' });
    client.close();
  });

  it('answers the standard grpc health check with SERVING once started', async () => {
    const client = await startWith(async (req) => req);
    const HealthClient = grpc.makeGenericClientConstructor(healthService, 'Health');
    const health = new HealthClient(client.getChannel().getTarget(), grpc.credentials.createInsecure());

    const res = await callUnary<{ status: string }>((cb) =>
      (health as unknown as { check(r: { service: string }, cb: grpc.requestCallback<{ status: string }>): void }).check({ service: '' }, cb),
    );

    expect(res.status).toBe('SERVING');
    health.close();
    client.close();
  });
});
