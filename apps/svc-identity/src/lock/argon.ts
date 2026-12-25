import { argon2 as nodeArgon2, randomBytes, timingSafeEqual, type Argon2Parameters } from 'node:crypto';
import { promisify } from 'node:util';

/** Argon2id cost: memory in KiB, passes (iterations) and lanes. */
export interface Argon2Params {
  memoryKiB: number;
  passes: number;
  parallelism: number;
}

/**
 * Production cost of a PIN hash: the second recommended option of RFC 9106 section 4 (64 MiB, 3 passes, 4 lanes). On the
 * development machine (Apple silicon, 10 cores) one hash takes about 55 ms; a slower CI machine takes longer, never
 * less memory. Only `resolveArgon2Params` can lower it, and only under NODE_ENV=test.
 */
export const DEFAULT_ARGON2_PARAMS: Argon2Params = { memoryKiB: 65536, passes: 3, parallelism: 4 };

const TAG_LENGTH = 32;
const SALT_LENGTH = 16;
const VERSION = 19;
// Bounds on what a stored hash may ask of us: a corrupt or hostile row must not make verification allocate gigabytes.
const MAX_MEMORY_KIB = 1 << 20;
const MAX_PASSES = 16;
const MAX_PARALLELISM = 16;

const argon2 = promisify(nodeArgon2);

export interface Argon2idInput {
  message: Buffer | string;
  salt: Buffer;
  /** Pepper: extra input that is never stored with the hash. */
  secret?: Buffer;
  associatedData?: Buffer;
  params: Argon2Params;
  tagLength: number;
}

/** Argon2id (RFC 9106) through node:crypto; asynchronous, so the work runs off the event loop. */
export function argon2id(input: Argon2idInput): Promise<Buffer> {
  const parameters: Argon2Parameters = {
    message: input.message,
    nonce: input.salt,
    parallelism: input.params.parallelism,
    tagLength: input.tagLength,
    memory: input.params.memoryKiB,
    passes: input.params.passes,
    ...(input.secret === undefined ? {} : { secret: input.secret }),
    ...(input.associatedData === undefined ? {} : { associatedData: input.associatedData }),
  };
  return argon2('argon2id', parameters);
}

export interface PinHashOptions {
  /** Server-side secret mixed into every hash and kept out of the database. */
  pepper: Buffer;
  params?: Argon2Params;
}

/**
 * Hashes a PIN with a fresh random salt and returns the PHC string `$argon2id$v=19$m=..,t=..,p=..$<salt>$<hash>`
 * (unpadded base64). This string is the only form in which a PIN is stored.
 */
export async function hashPin(pin: string, { pepper, params = DEFAULT_ARGON2_PARAMS }: PinHashOptions): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const tag = await argon2id({ message: pin, salt, secret: pepper, params, tagLength: TAG_LENGTH });
  return `$argon2id$v=${VERSION}$m=${params.memoryKiB},t=${params.passes},p=${params.parallelism}$${b64(salt)}$${b64(tag)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d{1,10}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/**
 * Checks a PIN against a stored PHC string, with the parameters stored in it. The comparison is constant-time. Anything that
 * is not a well-formed Argon2id string within the bounds above answers false.
 */
export async function verifyPin(pin: string, stored: string, { pepper }: { pepper: Buffer }): Promise<boolean> {
  const m = PHC.exec(stored);
  if (m === null) return false;
  const params: Argon2Params = { memoryKiB: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) };
  if (params.memoryKiB > MAX_MEMORY_KIB || params.passes < 1 || params.passes > MAX_PASSES || params.parallelism < 1 || params.parallelism > MAX_PARALLELISM) return false;
  if (params.memoryKiB < 8 * params.parallelism) return false;
  const salt = Buffer.from(m[4]!, 'base64');
  const expected = Buffer.from(m[5]!, 'base64');
  if (salt.length < 8 || expected.length < 4) return false;
  const actual = await argon2id({ message: pin, salt, secret: pepper, params, tagLength: expected.length });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const OVERRIDES = [
  ['PIN_ARGON2_MEMORY_KIB', 'memoryKiB'],
  ['PIN_ARGON2_PASSES', 'passes'],
  ['PIN_ARGON2_PARALLELISM', 'parallelism'],
] as const;

/**
 * The cost to use. Production always gets DEFAULT_ARGON2_PARAMS: `PIN_ARGON2_*` overrides are read only when
 * NODE_ENV=test, so a stray variable can not weaken the hash anywhere else.
 */
export function resolveArgon2Params(env: Record<string, string | undefined>): Argon2Params {
  if (env['NODE_ENV'] !== 'test') return { ...DEFAULT_ARGON2_PARAMS };
  const params = { ...DEFAULT_ARGON2_PARAMS };
  for (const [name, key] of OVERRIDES) {
    const raw = env[name];
    if (raw === undefined || raw === '') continue;
    if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${name} must be a positive integer`);
    params[key] = Number(raw);
  }
  return params;
}

const b64 = (bytes: Buffer): string => bytes.toString('base64').replace(/=+$/, '');
