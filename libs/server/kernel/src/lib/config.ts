export type Env = Record<string, string | undefined>;

/** Reads a required variable; throws naming the variable (never its value). */
export function requireEnv(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

export function optionalEnv(env: Env, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value === '' ? fallback : value;
}

export function intEnv(env: Env, name: string, fallback?: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    if (fallback === undefined) throw new Error(`Missing required environment variable ${name}`);
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) throw new Error(`Environment variable ${name} must be an integer`);
  return parsed;
}

/** Shape consumed by `configureInternalAuth` in `@wisetalk/server-grpc` (ADR 0008); kept structural so this lib needs no gRPC import. */
export interface InternalAuthEnvConfig {
  issuer: string;
  kid: string;
  privateKeyPem?: string;
  publicKeysPem: Record<string, string>;
}

const pem = (value: string) => value.replaceAll('\\n', '\n');

/**
 * Internal service-auth keys from the environment: INTERNAL_AUTH_PUBLIC_KEYS (JSON object kid -> SPKI PEM, required),
 * INTERNAL_AUTH_SIGNING_KEY (PKCS8 PEM, only on services that call others) and its INTERNAL_AUTH_KID.
 * `\n` escapes stand in for newlines so a PEM fits on one line. Errors name the variable, never its value.
 * `requireSigningKey`: for a service that signs calls (edge), a missing signing key is a startup error, not a verify-only config.
 */
export function loadInternalAuthConfig(env: Env, issuer: string, options: { requireSigningKey?: boolean } = {}): InternalAuthEnvConfig {
  const rawKeys = requireEnv(env, 'INTERNAL_AUTH_PUBLIC_KEYS');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || Object.values(parsed).some((v) => typeof v !== 'string')) {
    throw new Error('INTERNAL_AUTH_PUBLIC_KEYS must be a JSON object of kid to PEM string');
  }
  const publicKeysPem = Object.fromEntries(Object.entries(parsed as Record<string, string>).map(([kid, v]) => [kid, pem(v)]));
  const signing = optionalEnv(env, 'INTERNAL_AUTH_SIGNING_KEY', '');
  if (signing === '') {
    // A service that calls others (edge) would boot healthy and fail at its first call.
    if (options.requireSigningKey === true) throw new Error('INTERNAL_AUTH_SIGNING_KEY is required (this service signs internal calls)');
    return { issuer, kid: '', publicKeysPem };
  }
  return { issuer, kid: requireEnv(env, 'INTERNAL_AUTH_KID'), privateKeyPem: pem(signing), publicKeysPem };
}

/**
 * Key of user-session access tokens (ADR 0008): SESSION_SIGNING_KEY (PKCS8 PEM) and SESSION_KID, read by svc-identity only.
 * Deliberately not the INTERNAL_AUTH_* pair: those keys vouch for services, these for people's Devices, and each can be rotated alone.
 */
export function loadSessionSigningKey(env: Env): { kid: string; privateKeyPem: string } {
  const privateKeyPem = pem(requireEnv(env, 'SESSION_SIGNING_KEY'));
  return { kid: requireEnv(env, 'SESSION_KID'), privateKeyPem };
}

/**
 * Public keys edge checks access tokens with: SESSION_PUBLIC_KEYS, a JSON object kid -> SPKI PEM (several during rotation).
 * Undefined when unset, so edge without it starts but refuses every access token.
 */
export function loadSessionPublicKeys(env: Env): Record<string, string> | undefined {
  const raw = optionalEnv(env, 'SESSION_PUBLIC_KEYS', '');
  if (raw === '') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || Object.values(parsed).some((v) => typeof v !== 'string')) {
    throw new Error('SESSION_PUBLIC_KEYS must be a JSON object of kid to PEM string');
  }
  return Object.fromEntries(Object.entries(parsed as Record<string, string>).map(([kid, v]) => [kid, pem(v)]));
}

/**
 * DEV_OTP_SINK=1 puts one-time codes in an in-memory sink (and edge exposes them over HTTP) instead of sending them. Test
 * environments only: with NODE_ENV=production it throws, so a production process can not start with the sink on.
 */
export function devOtpSinkEnabled(env: Env): boolean {
  if (env['DEV_OTP_SINK'] !== '1') return false;
  if (env['NODE_ENV'] === 'production') throw new Error('DEV_OTP_SINK=1 is not allowed when NODE_ENV=production');
  return true;
}
