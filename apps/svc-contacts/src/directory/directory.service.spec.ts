import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ContactsError } from '../contacts.errors';
import { parseOprfServerKey } from '../oprf/oprf';
import { DirectoryService, MAX_BATCH_SIZE } from './directory.service';
import type { OprfQuotaLimiter } from './quota';

describe('DirectoryService guards and key parsing', () => {
  const serverKey = randomBytes(32);

  it('parses valid 32-byte hex and base64 OPRF server keys and rejects invalid ones', () => {
    const raw = randomBytes(32);
    expect(Buffer.from(parseOprfServerKey(raw.toString('hex')))).toEqual(raw);
    expect(Buffer.from(parseOprfServerKey(raw.toString('base64')))).toEqual(raw);
    expect(() => parseOprfServerKey('too-short')).toThrow();
    expect(() => parseOprfServerKey(randomBytes(16).toString('hex'))).toThrow();
  });

  it('rejects BATCH_TOO_LARGE before touching quota or OPRF evaluator', async () => {
    const admit = vi.fn(async () => true);
    const evaluate = vi.fn(async () => []);
    const svc = new DirectoryService({
      db: {} as never,
      serverKey,
      quota: { admit } as unknown as OprfQuotaLimiter,
      devicesResolver: { listAccountDevices: async () => new Map() },
      evaluate,
    });

    const tooMany = Array.from({ length: MAX_BATCH_SIZE + 1 }, () => randomBytes(32));
    await expect(svc.evaluateBlinded({ accountId: randomUUID(), blindedElements: tooMany })).rejects.toEqual(
      new ContactsError('BATCH_TOO_LARGE'),
    );
    expect(admit).not.toHaveBeenCalled();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('rejects RATE_LIMITED before running OPRF evaluation', async () => {
    const admit = vi.fn(async () => false);
    const evaluate = vi.fn(async () => []);
    const svc = new DirectoryService({
      db: {} as never,
      serverKey,
      quota: { admit } as unknown as OprfQuotaLimiter,
      devicesResolver: { listAccountDevices: async () => new Map() },
      evaluate,
    });

    await expect(svc.evaluateBlinded({ accountId: randomUUID(), blindedElements: [randomBytes(32)] })).rejects.toEqual(
      new ContactsError('RATE_LIMITED'),
    );
    expect(admit).toHaveBeenCalledTimes(1);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
