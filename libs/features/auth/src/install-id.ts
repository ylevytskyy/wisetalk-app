import type { SecretStore } from '@wisetalk/client-store';

const KEY = 'install-id';

function randomHex(bytes: number): string {
  const out = new Uint8Array(bytes);
  // Not a secret: edge uses it only to count requests per install. Hermes may lack WebCrypto, so fall back to Math.random.
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(out);
  else for (let i = 0; i < bytes; i++) out[i] = Math.floor(Math.random() * 256);
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The per-install id sent as X-Client-Fingerprint: made once, kept in the SecretStore. */
export async function getInstallId(secrets: SecretStore): Promise<string> {
  const existing = await secrets.get(KEY);
  if (existing !== null) return existing;
  const id = randomHex(16);
  await secrets.set(KEY, id);
  return id;
}
