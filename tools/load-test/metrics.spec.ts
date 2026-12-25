import { describe, expect, it } from 'vitest';
import { computePercentiles, evaluateGate, parseArgs, planWaves } from './metrics';

describe('load-test metrics & CLI', () => {
  it('computes p50/p95/p99/min/max/mean accurately', () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    const stats = computePercentiles(samples);
    expect(stats).toEqual({
      count: 100,
      minMs: 1,
      p50Ms: 50,
      p95Ms: 95,
      p99Ms: 99,
      maxMs: 100,
      meanMs: 50.5,
    });
  });

  it('plans non-overlapping connection ramp waves covering all devices', () => {
    expect(planWaves(500, 100)).toEqual([
      { start: 0, end: 100 },
      { start: 100, end: 200 },
      { start: 200, end: 300 },
      { start: 300, end: 400 },
      { start: 400, end: 500 },
    ]);
    expect(planWaves(250, 100)).toEqual([
      { start: 0, end: 100 },
      { start: 100, end: 200 },
      { start: 200, end: 250 },
    ]);
  });

  it('evaluates DoD #7 gate thresholds strictly', () => {
    const ok = evaluateGate({
      devicesConnected: 500,
      expectedDevices: 500,
      messagesDelivered: 250,
      expectedMessages: 250,
      errors: 0,
      stats: computePercentiles([12, 24, 48, 90, 120]),
      maxP95Ms: 300,
    });
    expect(ok).toEqual({ ok: true, reasons: [] });

    const fail = evaluateGate({
      devicesConnected: 499,
      expectedDevices: 500,
      messagesDelivered: 249,
      expectedMessages: 250,
      errors: 1,
      stats: computePercentiles([310, 320]),
      maxP95Ms: 300,
    });
    expect(fail.ok).toBe(false);
    expect(fail.reasons).toHaveLength(4);
  });

  it('parses local and scale-10k CLI profiles with overrides', () => {
    expect(parseArgs(['--profile', 'local'])).toEqual({
      profile: 'local',
      devices: 500,
      messages: 250,
      waveSize: 100,
      concurrency: 25,
      maxP95Ms: 300,
    });
    expect(parseArgs(['--profile', 'scale-10k'])).toEqual({
      profile: 'scale-10k',
      devices: 10_000,
      messages: 1_000,
      waveSize: 250,
      concurrency: 50,
      maxP95Ms: 300,
    });
    expect(parseArgs(['--profile', 'local', '--devices', '100', '--messages', '50', '--p95-ms', '250'])).toMatchObject({
      devices: 100,
      messages: 50,
      maxP95Ms: 250,
    });
    expect(() => parseArgs(['--profile', 'unknown'])).toThrow(/Unsupported/);
    expect(() => parseArgs(['--devices', '3'])).toThrow(/even integer/);
  });
});
