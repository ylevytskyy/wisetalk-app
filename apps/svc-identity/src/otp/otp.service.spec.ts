import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import type { OtpProvider } from './otp.provider';
import { DevOtpProvider } from './dev.provider';
import { DevOtpSink } from './dev-sink';
import { OtpRateLimiter } from './rate-limit';
import { OtpError, OtpService } from './otp.service';
import { SCHEMA } from '../schema';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
const MINUTE = 60_000;
const START = 1_700_000_000_000;

describe('OtpService (real Postgres and Valkey)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let valkey: Valkey;
  let service: ServiceDb;
  let clock = START;
  let phoneSeq = 0;

  beforeAll(async () => {
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_identity', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_identity', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(vk.url);
  });
  afterAll(async () => {
    valkey?.disconnect();
    await service?.pool.end();
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  function setup(provider?: OtpProvider, logs: string[] = []) {
    clock = START;
    const sink = new DevOtpSink();
    const service_ = new OtpService({
      provider: provider ?? new DevOtpProvider(sink),
      db: service.db,
      limiter: new OtpRateLimiter(valkey, () => clock),
      hmacKey: HMAC_KEY,
      now: () => clock,
      logger: { log: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) },
    });
    const seq = (phoneSeq += 1);
    const phone = `+38050${String(seq).padStart(7, '0')}`;
    return { sink, otp: service_, phone, req: (over = {}) => ({ phone, clientIp: `10.0.0.${seq}`, fingerprint: `fingerprint-${seq}-abcdef`, ...over }) };
  }

  it('puts a 6-digit code in the sink and stores only HMACs of it, expiring in 5 minutes', async () => {
    const { sink, otp, phone, req } = setup();

    await otp.requestCode(req());

    const code = sink.peek(phone);
    expect(code).toMatch(/^\d{6}$/);
    const rows = (await pg.admin.query('select * from identity.codes')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].phone_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(JSON.stringify(rows)).not.toContain(phone);
    expect(new Date(rows[0].expires_at).getTime()).toBe(START + 5 * MINUTE);
    expect(rows[0].consumed_at).toBeNull();
  });

  it('accepts the right code once and refuses it the second time', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;

    expect(await otp.consume(phone, code, service.db)).toBe(true);
    expect(await otp.consume(phone, code, service.db)).toBe(false);
  });

  it('refuses a code from 5 minutes on and accepts it one millisecond before', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;

    clock = START + 5 * MINUTE;
    expect(await otp.consume(phone, code, service.db)).toBe(false);
    clock = START + 5 * MINUTE - 1;
    expect(await otp.consume(phone, code, service.db)).toBe(true);
  });

  it('refuses a wrong code and leaves the right one usable', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;
    const wrong = code === '000000' ? '000001' : '000000';

    expect(await otp.consume(phone, wrong, service.db)).toBe(false);
    expect(await otp.consume(phone, code, service.db)).toBe(true);
  });

  it('invalidates the code on the 5th wrong entry, so even the right code is then refused', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < 4; i++) expect(await otp.consume(phone, wrong, service.db)).toBe(false);
    // Four wrong entries leave the right code usable (a twin number, so this one keeps its count).
    const twin = setup();
    await twin.otp.requestCode(twin.req());
    for (let i = 0; i < 4; i++) await twin.otp.consume(twin.phone, wrong, service.db);
    expect(await twin.otp.consume(twin.phone, twin.sink.peek(twin.phone)!, service.db)).toBe(true);

    expect(await otp.consume(phone, wrong, service.db)).toBe(false); // 5th wrong entry
    expect(await otp.consume(phone, code, service.db)).toBe(false);
  });

  it('counts concurrent wrong entries in arrival order: the right code sent after 59 wrong ones is refused', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;
    const wrong = code === '000000' ? '000001' : '000000';

    // 60 attempts at once through the pool (10 connections): attempt 60 is the right code, long after the 5th wrong one.
    const answers = await Promise.all([...Array.from({ length: 59 }, () => otp.consume(phone, wrong, service.db)), otp.consume(phone, code, service.db)]);

    expect(answers[59]).toBe(false);
    expect(answers.filter(Boolean)).toHaveLength(0);
    const rows = (await pg.admin.query('select attempts from identity.codes')).rows;
    expect(Math.max(...rows.map((r: { attempts: number }) => r.attempts))).toBeLessThanOrEqual(5);
  });

  it('checks the right code without using it up, so it can be checked again and then consumed', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;

    expect(await otp.check(phone, code, service.db)).toBe(true);
    expect(await otp.check(phone, code, service.db)).toBe(true);
    expect(await otp.consume(phone, code, service.db)).toBe(true);
    expect(await otp.check(phone, code, service.db)).toBe(false);
  });

  it('counts a wrong entry in a check like one in consume: the 5th retires the code', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const code = sink.peek(phone)!;
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < 4; i++) expect(await otp.check(phone, wrong, service.db)).toBe(false);
    expect(await otp.check(phone, wrong, service.db)).toBe(false); // 5th wrong entry

    expect(await otp.check(phone, code, service.db)).toBe(false);
    expect(await otp.consume(phone, code, service.db)).toBe(false);
  });

  it('invalidates the earlier code when a new one is issued for the same number', async () => {
    const { sink, otp, phone, req } = setup();
    await otp.requestCode(req());
    const first = sink.peek(phone)!;
    clock += MINUTE + 1;
    await otp.requestCode(req());
    const second = sink.peek(phone)!;
    // Two independent draws could coincide once in a million runs; then the old code is the new one.
    if (first === second) return;

    expect(await otp.consume(phone, first, service.db)).toBe(false);
    expect(await otp.consume(phone, second, service.db)).toBe(true);
  });

  it.each(['+14155550100', '+48123456789', '+79001234567', '+38112345678'])('rejects %s as UNSUPPORTED_REGION before any provider call or write', async (number) => {
    const calls: string[] = [];
    const { otp, req } = setup({ send: async (phone) => (calls.push(phone), { ok: true }) });
    const before = (await pg.admin.query('select count(*)::int as n from identity.codes')).rows[0].n;

    await expect(otp.requestCode(req({ phone: number }))).rejects.toMatchObject({ code: 'UNSUPPORTED_REGION' });

    expect(calls).toEqual([]);
    expect((await pg.admin.query('select count(*)::int as n from identity.codes')).rows[0].n).toBe(before);
  });

  it.each(['', '+38', '380501234567', '+380abc', '+38050123456', '+3805012345678', '+380 50 123 45 67'])('rejects the malformed number %j as INVALID_PHONE', async (number) => {
    const { otp, req } = setup();

    await expect(otp.requestCode(req({ phone: number }))).rejects.toBeInstanceOf(OtpError);
    await expect(otp.requestCode(req({ phone: number }))).rejects.toMatchObject({ code: 'INVALID_PHONE' });
  });

  describe('request limits end to end', () => {
    const SECOND = 1000;
    const num = () => `+38067${String((phoneSeq += 1)).padStart(7, '0')}`;

    it.each([
      {
        limit: 'number per 60 s',
        admitted: 1,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          await otp.requestCode(r());
          return otp.requestCode(r());
        },
      },
      {
        limit: 'number per hour',
        admitted: 5,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          for (let i = 0; i < 5; i++) {
            await otp.requestCode(r());
            clock += 61 * SECOND;
          }
          return otp.requestCode(r());
        },
      },
      {
        limit: 'IP per day',
        admitted: 20,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          for (let i = 0; i < 20; i++) await otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx` }));
          return otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx` }));
        },
      },
      {
        limit: 'IP per day for addresses of one IPv6 /64',
        admitted: 20,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          for (let i = 0; i < 20; i++) await otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx`, clientIp: `2001:db8:1:2:${i + 1}::${i + 7}` }));
          return otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx`, clientIp: '2001:db8:1:2:ffff:ffff:ffff:ffff' }));
        },
      },
      {
        limit: 'IP per day for an IPv4 address written IPv4-mapped',
        admitted: 20,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          for (let i = 0; i < 10; i++) await otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx`, clientIp: '198.51.100.9' }));
          for (let i = 0; i < 10; i++) await otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx`, clientIp: '::ffff:198.51.100.9' }));
          return otp.requestCode(r({ phone: num(), fingerprint: `fp-${num()}-xxxxxxxx`, clientIp: '::FFFF:198.51.100.9' }));
        },
      },
      {
        limit: 'fingerprint per day',
        admitted: 10,
        run: async (otp: OtpService, r: (o?: object) => { phone: string }) => {
          for (let i = 0; i < 10; i++) await otp.requestCode(r({ phone: num(), clientIp: `192.0.2.${i + 1}` }));
          return otp.requestCode(r({ phone: num(), clientIp: '192.0.2.200' }));
        },
      },
    ])('answers RATE_LIMITED, with no provider call, when the $limit is exceeded', async ({ run, admitted }) => {
      const sent: string[] = [];
      const { otp, req } = setup({ send: async (_p, code) => (sent.push(code), { ok: true }) });

      await expect(run(otp, req)).rejects.toMatchObject({ code: 'RATE_LIMITED' });

      // The refused request reached no provider.
      expect(sent).toHaveLength(admitted);
    });
  });

  it.each([
    { how: 'reports failure', provider: { send: async () => ({ ok: false as const, reason: 'unavailable' as const }) } },
    {
      how: 'throws',
      provider: {
        send: async () => {
          throw new Error('boom');
        },
      },
    },
  ])('answers PROVIDER_UNAVAILABLE and leaves no live code when the provider $how', async ({ provider }) => {
    const { otp, req } = setup(provider);
    await pg.admin.query('delete from identity.codes');

    await expect(otp.requestCode(req())).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });

    const live = await pg.admin.query('select count(*)::int as n from identity.codes where consumed_at is null and expires_at > $1', [new Date(clock)]);
    expect(live.rows[0].n).toBe(0);
  });

  it('logs only a hash of the number: no number, no code, in served and refused requests', async () => {
    const logs: string[] = [];
    const { sink, otp, phone, req } = setup(undefined, logs);

    await otp.requestCode(req());
    await otp.requestCode(req()).catch(() => undefined); // refused: 60 s limit

    const all = logs.join('\n');
    expect(all).toMatch(/phone=[0-9a-f]{12}\b/);
    // The hash tag is hex and may hold six decimal digits by chance; look for the code in what is left.
    const rest = all.replace(/phone=[0-9a-f]{12}\b/g, '');
    expect(rest).not.toContain(phone);
    expect(rest).not.toContain(phone.slice(1));
    expect(rest).not.toContain(sink.peek(phone)!);
    expect(logs.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses to be built with an HMAC key shorter than 32 characters', () => {
    expect(() => new OtpService({ provider: new DevOtpProvider(new DevOtpSink()), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: 'too-short' })).toThrow(/32/);
  });
});
