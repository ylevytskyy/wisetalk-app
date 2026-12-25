// Server-side RFC 9497 OPRF helper (`ristretto255-SHA512`) for `svc-contacts` (ADR 0010, M4 S3).
// Loads the exact same compiled `wt-crypto-core` WASM binary produced by `client-crypto:build-wasm`
// (copied into `./generated/` by the `build-oprf-wasm` target) with no browser globals.
import init, {
  oprfBlind as wasmOprfBlind,
  oprfEvaluate as wasmOprfEvaluate,
  oprfFinalize as wasmOprfFinalize,
  oprfHashDirect as wasmOprfHashDirect,
} from './generated/wt_crypto';
import wasmBase64 from './generated/wt_crypto_wasm_b64';

export const OPRF_SERVER_KEY_BYTES = 32;
export const OPRF_BLINDED_BYTES = 32;
export const OPRF_TOKEN_BYTES = 64;
export const TOKEN_PREFIX_BYTES = 2;
export const TOKEN_PREFIX_HEX_LEN = TOKEN_PREFIX_BYTES * 2;

let ready: Promise<unknown> | null = null;

function ensureInit(): Promise<unknown> {
  if (!ready) {
    const buf = Buffer.from(wasmBase64, 'base64');
    ready = init({ module_or_path: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) });
  }
  return ready;
}

/**
 * Parses `OPRF_SERVER_KEY` (64-char hex or 32-byte base64) into a 32-byte Uint8Array.
 */
export function parseOprfServerKey(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return new Uint8Array(Buffer.from(trimmed, 'hex'));
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === OPRF_SERVER_KEY_BYTES && b64.toString('base64') === trimmed) {
    return new Uint8Array(b64.buffer, b64.byteOffset, b64.byteLength);
  }
  throw new Error('OPRF_SERVER_KEY must be a 32-byte hex (64 chars) or standard base64 string');
}

/** Returns the first 2 bytes of a 64-byte OPRF token as 4 lowercase hex characters. */
export function tokenPrefixHex(token: Uint8Array): string {
  if (token.length !== OPRF_TOKEN_BYTES) {
    throw new Error(`Expected ${OPRF_TOKEN_BYTES}-byte OPRF token, got ${token.length}`);
  }
  return Buffer.from(token.subarray(0, TOKEN_PREFIX_BYTES)).toString('hex');
}

/**
 * Evaluates a batch of 32-byte blinded Ristretto255 elements under `serverKey` (32-byte seed).
 */
export async function oprfEvaluate(serverKey: Uint8Array, blinded: Uint8Array[]): Promise<Uint8Array[]> {
  await ensureInit();
  return wasmOprfEvaluate(serverKey, blinded) as Uint8Array[];
}

/**
 * Directly evaluates a plaintext input (normalized E.164 phone number during signup indexing)
 * under `serverKey`, producing the exact same 64-byte token as `blind -> evaluate -> finalize`.
 */
export async function oprfHashDirect(serverKey: Uint8Array, input: string): Promise<Uint8Array> {
  await ensureInit();
  return wasmOprfHashDirect(serverKey, input);
}

/** Client-side blind helper exposed for service integration tests without crossing scope:client. */
export async function oprfBlindForTest(inputs: string[]): Promise<{ blinded: Uint8Array[]; states: Uint8Array[] }> {
  await ensureInit();
  const [blinded, states] = wasmOprfBlind(inputs) as [Uint8Array[], Uint8Array[]];
  return { blinded, states };
}

/** Client-side finalize helper exposed for service integration tests without crossing scope:client. */
export async function oprfFinalizeForTest(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]> {
  await ensureInit();
  return wasmOprfFinalize(states, evaluated) as Uint8Array[];
}
