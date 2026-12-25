export type LoadProfile = 'local' | 'scale-10k';

export interface LoadTestCliOptions {
  profile: LoadProfile;
  devices: number;
  messages: number;
  waveSize: number;
  concurrency: number;
  maxP95Ms: number;
}

export interface PercentileStats {
  count: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
}

export interface LoadGateInput {
  devicesConnected: number;
  expectedDevices: number;
  messagesDelivered: number;
  expectedMessages: number;
  errors: number;
  stats: PercentileStats;
  maxP95Ms: number;
}

export interface LoadGateVerdict {
  ok: boolean;
  reasons: string[];
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export function computePercentiles(samples: readonly number[]): PercentileStats {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    count: sorted.length,
    minMs: round(sorted[0]!),
    p50Ms: round(percentile(sorted, 50)),
    p95Ms: round(percentile(sorted, 95)),
    p99Ms: round(percentile(sorted, 99)),
    maxMs: round(sorted[sorted.length - 1]!),
    meanMs: round(sum / sorted.length),
  };
}

export function planWaves(totalDevices: number, waveSize: number): Array<{ start: number; end: number }> {
  if (totalDevices <= 0 || waveSize <= 0) return [];
  const waves: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < totalDevices; start += waveSize) {
    waves.push({ start, end: Math.min(totalDevices, start + waveSize) });
  }
  return waves;
}

export function evaluateGate(input: LoadGateInput): LoadGateVerdict {
  const reasons: string[] = [];
  if (input.devicesConnected < input.expectedDevices) {
    reasons.push(`devicesConnected ${input.devicesConnected} < expected ${input.expectedDevices}`);
  }
  if (input.messagesDelivered < input.expectedMessages) {
    reasons.push(`messagesDelivered ${input.messagesDelivered} < expected ${input.expectedMessages}`);
  }
  if (input.errors > 0) {
    reasons.push(`errors ${input.errors} > 0`);
  }
  if (input.stats.count === 0) {
    reasons.push('no latency samples recorded');
  } else if (input.stats.p95Ms >= input.maxP95Ms) {
    reasons.push(`p95 ${input.stats.p95Ms}ms >= threshold ${input.maxP95Ms}ms`);
  }
  return { ok: reasons.length === 0, reasons };
}

export function parseArgs(argv: readonly string[]): LoadTestCliOptions {
  let profile: LoadProfile = 'local';
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith('--') && i + 1 < argv.length) {
      flags.set(arg.slice(2), argv[i + 1]!);
      i += 1;
    }
  }
  const rawProfile = flags.get('profile');
  if (rawProfile === 'local' || rawProfile === 'scale-10k') {
    profile = rawProfile;
  } else if (rawProfile !== undefined) {
    throw new Error(`Unsupported --profile "${rawProfile}" (expected "local" or "scale-10k")`);
  }

  const defaults =
    profile === 'scale-10k'
      ? { devices: 10_000, messages: 1_000, waveSize: 250, concurrency: 50, maxP95Ms: 300 }
      : { devices: 500, messages: 250, waveSize: 100, concurrency: 25, maxP95Ms: 300 };

  const num = (name: string, fallback: number): number => {
    const raw = flags.get(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Invalid --${name} value "${raw}"`);
    return n;
  };

  const devices = num('devices', defaults.devices);
  if (devices < 2 || devices % 2 !== 0) {
    throw new Error(`--devices must be an even integer >= 2 (got ${devices})`);
  }

  return {
    profile,
    devices,
    messages: num('messages', defaults.messages),
    waveSize: num('wave-size', defaults.waveSize),
    concurrency: num('concurrency', defaults.concurrency),
    maxP95Ms: num('p95-ms', defaults.maxP95Ms),
  };
}
