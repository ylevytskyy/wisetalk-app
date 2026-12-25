/** The callers here fill byte arrays; expo-crypto's generic signature is assignable to this. */
type RandomSource = (array: Uint8Array) => Uint8Array;
interface Host {
  crypto?: { getRandomValues?: unknown };
}

/**
 * Hermes has no `crypto.getRandomValues`; client-store (the storage key of the encrypted MLS state) and the install id read it. Adds
 * it from `source` (the OS random generator, through expo-crypto) when the runtime lacks one, and never replaces an existing one.
 */
export function installRandomValues(host: Host, source: RandomSource): void {
  if (typeof host.crypto?.getRandomValues === 'function') return;
  host.crypto = Object.assign(host.crypto ?? {}, { getRandomValues: source });
}
