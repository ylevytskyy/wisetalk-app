import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  DEFAULT_INVITE_BASE_URL,
  formatInviteUrl,
  parseInviteUrl,
} from './invite-url';

describe('invite-url', () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 13) & 0xff);

  it('round-trips bytes through base64url without +, /, or = padding', () => {
    const encoded = bytesToBase64Url(key);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(base64UrlToBytes(encoded)).toEqual(key);
  });

  it('formats an invite link with groupMetaKey exclusively in the URL #fragment', () => {
    const url = formatInviteUrl('tok-abc-123', key);
    expect(DEFAULT_INVITE_BASE_URL).toBe('https://wisetalk.wiseland.dev');
    expect(url.startsWith(`${DEFAULT_INVITE_BASE_URL}/g/tok-abc-123#`)).toBe(true);
    const parsedUrl = new URL(url);
    expect(parsedUrl.pathname).toBe('/g/tok-abc-123');
    expect(parsedUrl.search).toBe('');
    expect(parsedUrl.hash).toBe(`#${bytesToBase64Url(key)}`);
  });

  it('parses https, custom-scheme, and relative /g/ invite URLs', () => {
    const b64u = bytesToBase64Url(key);

    expect(parseInviteUrl(`https://wisetalk.wiseland.dev/g/tok-1#${b64u}`)).toEqual({
      token: 'tok-1',
      groupMetaKey: key,
    });
    expect(parseInviteUrl(`wisetalk://g/tok-2#${b64u}`)).toEqual({
      token: 'tok-2',
      groupMetaKey: key,
    });
    expect(parseInviteUrl(`/g/tok-3#${b64u}`)).toEqual({
      token: 'tok-3',
      groupMetaKey: key,
    });
  });

  it('rejects malformed URLs, missing fragments, and non-32-byte keys', () => {
    const shortKey = bytesToBase64Url(new Uint8Array(16));
    expect(parseInviteUrl('https://wisetalk.wiseland.dev/g/tok-1')).toBeNull();
    expect(parseInviteUrl(`https://wisetalk.wiseland.dev/g/tok-1#${shortKey}`)).toBeNull();
    expect(parseInviteUrl(`https://wisetalk.wiseland.dev/other/tok-1#${bytesToBase64Url(key)}`)).toBeNull();
    expect(parseInviteUrl('not a url')).toBeNull();
  });

  it('throws when formatting with a non-32-byte key or empty token', () => {
    expect(() => formatInviteUrl('', key)).toThrow();
    expect(() => formatInviteUrl('tok-1', new Uint8Array(16))).toThrow();
  });
});
