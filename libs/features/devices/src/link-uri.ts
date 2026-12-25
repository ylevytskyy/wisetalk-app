export interface ParsedLinkUri {
  sessionId: string;
  /** 32-byte out-of-band link secret (never sent to server). */
  linkSecret: Uint8Array;
  /** 32-byte Ed25519 identity public key of the linking Device. */
  identityPublicKey: Uint8Array;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function fromBase64(str: string): Uint8Array {
  const binary = atob(str);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function buildLinkUri(input: ParsedLinkUri): string {
  const s = encodeURIComponent(input.sessionId);
  const k = encodeURIComponent(toBase64Url(input.linkSecret));
  const pk = encodeURIComponent(toBase64Url(input.identityPublicKey));
  return `wisetalk://link?s=${s}&k=${k}&pk=${pk}`;
}

export function parseLinkUri(raw: string): ParsedLinkUri | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('wisetalk://link?')) return null;
  const query = trimmed.slice('wisetalk://link?'.length);
  const params = new URLSearchParams(query);
  const sessionId = params.get('s') ?? '';
  const k = params.get('k') ?? '';
  const pk = params.get('pk') ?? '';
  if (!UUID.test(sessionId) || k.length === 0 || pk.length === 0) return null;
  try {
    const linkSecret = fromBase64Url(k);
    const identityPublicKey = fromBase64Url(pk);
    if (linkSecret.length !== 32 || identityPublicKey.length !== 32) return null;
    return { sessionId, linkSecret, identityPublicKey };
  } catch {
    return null;
  }
}
