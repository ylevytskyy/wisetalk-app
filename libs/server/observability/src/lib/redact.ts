export const REDACTED = '[REDACTED]';
/** Emitted in place of any value that could not be redacted safely; the raw input is never written. */
export const UNREDACTABLE = '[UNREDACTABLE]';
const MAX_DEPTH = 100;

// Field names compared case-insensitively with separators removed, so `phone_number`, `phoneNumber` and
// `Phone` all match. `key*` covers keyId, keyPackage, key_material; a name ending in `key` covers apiKey, privateKey.
const SENSITIVE_PREFIXES = ['phone', 'otp', 'ciphertext', 'key', 'sealedmanifest', 'setcookie'];

// Credential words, matched as whole words of a camelCase / snake / kebab name: `pin`, `currentPin`, `refresh_token`,
// `Authorization`, `verificationCode`, `pollSecret`, `password`, `cookie`. A word match (not a prefix) keeps `pinned` out; `statusCode` is not a secret.
const SENSITIVE_WORDS = new Set([
  'pin',
  'pins',
  'token',
  'tokens',
  'authorization',
  'code',
  'codes',
  'password',
  'passwords',
  'passwd',
  'secret',
  'secrets',
  'cookie',
  'cookies',
  'pepper',
  'hmac',
  'credential',
  'credentials',
  'private',
]);

function isSensitiveKey(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_PREFIXES.some((p) => normalized.startsWith(p)) || normalized.endsWith('key')) return true;
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  if (words.includes('status')) return false;
  return words.some((w) => SENSITIVE_WORDS.has(w));
}

// A "+" number of 9 to 15 digits with the usual separators: +380501234567, +380 (50) 123-45-67, +14155550123.
const PHONE_IN_TEXT = /\+\d(?:[\s().-]*\d){8,14}/g;
// Unprefixed Ukrainian E.164 digits (e.g. TurboSMS wire format `380501234567`).
const UNPREFIXED_PHONE_IN_TEXT = /\b380\d{9}\b/g;
// `otp=123456`, `"phone":"0501234567"`, `key: abc` inside a message or a serialized body.
// The camelCase names (`currentPin`, `refreshToken`, `pollSecret`) are matched from the capital; `statusCode` is left alone. A Bearer/Basic
// scheme in front of the value goes with it.
const NAME_IN_TEXT = String.raw`(?:\b(?:phone|otp|ciphertext|key|pin|code|token|authorization|password|passwd|secret|cookie|pepper|hmac|credential)s?|(?<=[a-z])(?<!status)(?:Pin|Code|Token|Authorization|Password|Secret|Cookie|Credential)s?)[\w-]*`;
const PAIR_IN_TEXT = new RegExp(String.raw`(["']?${NAME_IN_TEXT}["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?("[^"]*"|'[^']*'|[^\s,;}&"']+)`, 'gi');
// A credential that travels alone in a message: `Bearer eyJ...`, `Basic dXNlcjpwYXNz`, raw JWTs, or `wt_refresh=...` cookies.
const BEARER_IN_TEXT = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const JWT_IN_TEXT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const REFRESH_COOKIE_IN_TEXT = /\bwt_refresh=[^\s;,'"]+/g;

function redactText(text: string): string {
  return text
    .replace(PAIR_IN_TEXT, `$1${REDACTED}`)
    .replace(BEARER_IN_TEXT, REDACTED)
    .replace(JWT_IN_TEXT, REDACTED)
    .replace(REFRESH_COOKIE_IN_TEXT, `wt_refresh=${REDACTED}`)
    .replace(PHONE_IN_TEXT, REDACTED)
    .replace(UNPREFIXED_PHONE_IN_TEXT, REDACTED);
}

function walk(value: unknown, seen: WeakMap<object, unknown>, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new RangeError('redact: nesting too deep'); // safeRedact turns this into UNREDACTABLE
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Error) {
    const copy = new Error(redactText(value.message));
    copy.name = value.name;
    seen.set(value, copy);
    if (value.stack !== undefined) copy.stack = redactText(value.stack);
    if ('cause' in value && value.cause !== undefined) {
      copy.cause = walk(value.cause, seen, depth + 1);
    }
    return copy;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(walk(item, seen, depth + 1));
    return out;
  }
  if (ArrayBuffer.isView(value)) return `[binary ${value.byteLength} bytes]`; // never print raw bytes (ciphertext, keys)
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return redactText(String(value));
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [name, item] of Object.entries(value)) out[name] = isSensitiveKey(name) ? REDACTED : walk(item, seen, depth + 1);
  return out;
}

/**
 * Returns a copy of `value` that is safe to log: values of fields named phone*, otp*, ciphertext*, key* (or ending in
 * `key`), or with the word pin, code, token or authorization in the name, are replaced at any depth, and `+<digits>` phone numbers and `name=value` pairs of those names are masked
 * inside every string. Never mutates the input. Throws on nesting deeper than MAX_DEPTH; use `safeRedact` to log.
 */
export function redact(value: unknown): unknown {
  return walk(value, new WeakMap(), 0);
}

/** Like `redact`, but never throws: if redaction fails for any reason the result is `UNREDACTABLE`, never the raw input. */
export function safeRedact(value: unknown): unknown {
  try {
    return redact(value);
  } catch {
    return UNREDACTABLE;
  }
}
