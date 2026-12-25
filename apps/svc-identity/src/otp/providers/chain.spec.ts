import { describe, expect, it } from 'vitest';
import type { OtpProvider, SendResult } from '../otp.provider';
import { ProviderChain } from './chain';

function fake(name: string, log: string[], result: SendResult | 'throw', hold = 5): OtpProvider & { active: number; maxActive: number } {
  const p = {
    active: 0,
    maxActive: 0,
    async send(): Promise<SendResult> {
      log.push(`start:${name}`);
      p.active++;
      p.maxActive = Math.max(p.maxActive, p.active);
      await new Promise((r) => setTimeout(r, hold));
      p.active--;
      log.push(`end:${name}`);
      if (result === 'throw') throw new Error('boom');
      return result;
    },
  };
  return p;
}
const UNAVAILABLE: SendResult = { ok: false, reason: 'unavailable' };
const REJECTED: SendResult = { ok: false, reason: 'rejected' };

describe('ProviderChain', () => {
  it('calls the next provider when the first is unavailable, then the third on the second failure', async () => {
    const log: string[] = [];
    const chain = new ProviderChain([fake('telegram', log, UNAVAILABLE), fake('turbosms', log, UNAVAILABLE), fake('twilio', log, { ok: true })]);
    expect(await chain.send('+380501234567', '123456')).toEqual({ ok: true });
    expect(log).toEqual(['start:telegram', 'end:telegram', 'start:turbosms', 'end:turbosms', 'start:twilio', 'end:twilio']);
  });

  it('stops at the first success and never calls a later provider', async () => {
    const log: string[] = [];
    const chain = new ProviderChain([fake('telegram', log, UNAVAILABLE), fake('turbosms', log, { ok: true }), fake('twilio', log, { ok: true })]);
    expect(await chain.send('+380501234567', '123456')).toEqual({ ok: true });
    expect(log.some((l) => l.endsWith('twilio'))).toBe(false);
  });

  it('never runs two providers at once for one request', async () => {
    const log: string[] = [];
    const ps = [fake('a', log, UNAVAILABLE, 15), fake('b', log, UNAVAILABLE, 15), fake('c', log, UNAVAILABLE, 15)];
    await new ProviderChain(ps).send('+380501234567', '123456');
    expect(log.join(',')).toBe('start:a,end:a,start:b,end:b,start:c,end:c');
  });

  it('treats a throwing provider as unavailable and moves on', async () => {
    const log: string[] = [];
    const chain = new ProviderChain([fake('a', log, 'throw'), fake('b', log, { ok: true })]);
    expect(await chain.send('+380501234567', '123456')).toEqual({ ok: true });
  });

  it('reports unavailable when every provider failed and at least one was unavailable', async () => {
    const chain = new ProviderChain([fake('a', [], REJECTED), fake('b', [], UNAVAILABLE)]);
    expect(await chain.send('+380501234567', '123456')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('reports rejected when every provider rejected the request', async () => {
    const chain = new ProviderChain([fake('a', [], REJECTED), fake('b', [], REJECTED)]);
    expect(await chain.send('+380501234567', '123456')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('reports unavailable for an empty chain', async () => {
    expect(await new ProviderChain([]).send('+380501234567', '123456')).toEqual({ ok: false, reason: 'unavailable' });
  });
});
