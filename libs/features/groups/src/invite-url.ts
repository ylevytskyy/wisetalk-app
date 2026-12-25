import { GROUP_META_KEY_LEN } from '@wisetalk/client-crypto';

export const DEFAULT_INVITE_BASE_URL = 'https://wisetalk.wiseland.dev';

export interface ParsedInviteUrl {
  token: string;
  groupMetaKey: Uint8Array;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Formats a shareable Group Invite URL carrying `groupMetaKey` exclusively in the `#fragment`
 * (never transmitted over HTTP).
 */
export function formatInviteUrl(
  token: string,
  groupMetaKey: Uint8Array,
  baseUrl: string = DEFAULT_INVITE_BASE_URL,
): string {
  if (!token || token.includes('#')) {
    throw new Error('groups: invite token must be non-empty and must not contain #');
  }
  if (groupMetaKey.byteLength !== GROUP_META_KEY_LEN) {
    throw new Error(`groups: groupMetaKey must be ${GROUP_META_KEY_LEN} bytes`);
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  return `${normalizedBase}/g/${encodeURIComponent(token)}#${bytesToBase64Url(groupMetaKey)}`;
}

/**
 * Parses a Group Invite URL (`https://.../g/<token>#<b64url>`, `wisetalk://g/<token>#<b64url>`,
 * or `/g/<token>#<b64url>`) and validates the 32-byte `#fragment` key.
 */
export function parseInviteUrl(raw: string): ParsedInviteUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let pathAndToken: string;
  let hash: string;
  try {
    if (trimmed.startsWith('/')) {
      const url = new URL(trimmed, DEFAULT_INVITE_BASE_URL);
      pathAndToken = url.pathname;
      hash = url.hash;
    } else {
      const url = new URL(trimmed);
      // Support both `https://wisetalk.wiseland.dev/g/<token>#...` and `wisetalk://g/<token>#...`
      pathAndToken = url.host === 'g' ? `/g${url.pathname}` : url.pathname;
      hash = url.hash;
    }
  } catch {
    return null;
  }

  const match = /^\/g\/([^/?#]+)$/.exec(pathAndToken);
  if (!match) return null;

  const fragment = hash.startsWith('#') ? hash.slice(1) : '';
  if (!fragment) return null;

  const groupMetaKey = base64UrlToBytes(fragment);
  if (groupMetaKey === null || groupMetaKey.byteLength !== GROUP_META_KEY_LEN) {
    return null;
  }

  let token: string;
  try {
    token = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  if (!token) return null;

  return { token, groupMetaKey };
}
