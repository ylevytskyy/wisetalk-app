// Node server-side RFC 9497 OPRF helper (`ristretto255-SHA512`) for `svc-contacts` (ADR 0010, M4 S1).
// Loads the same `wt-crypto-core` WASM binary directly from embedded base64 bytes with no browser
// globals (`window`, `document`, `fetch`, or `atob` are not required).
import init, {
  oprfEvaluate as wasmOprfEvaluate,
  oprfHashDirect as wasmOprfHashDirect,
} from './generated/wt_crypto';
import wasmBase64 from './generated/wt_crypto_wasm_b64';

let ready: Promise<unknown> | null = null;

function decodeBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function ensureInit(): Promise<unknown> {
  if (!ready) {
    ready = init({ module_or_path: decodeBase64(wasmBase64) });
  }
  return ready;
}

/**
 * Evaluates a batch of 32-byte blinded Ristretto255 elements under `serverKey` (32-byte seed).
 */
export async function oprfEvaluate(serverKey: Uint8Array, blinded: Uint8Array[]): Promise<Uint8Array[]> {
  await ensureInit();
  return wasmOprfEvaluate(serverKey, blinded) as Uint8Array[];
}

/**
 * Directly evaluates a plaintext input (e.g. normalized E.164 phone number during signup indexing)
 * under `serverKey`, producing the exact same 64-byte token as `blind -> evaluate -> finalize`.
 */
export async function oprfHashDirect(serverKey: Uint8Array, input: string): Promise<Uint8Array> {
  await ensureInit();
  return wasmOprfHashDirect(serverKey, input);
}
