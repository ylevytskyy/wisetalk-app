import { describe, expect, it } from 'vitest';
import { clearRefreshCookie, isWebClient, readRefreshCookie, refreshCookie } from './cookie';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP_-0123456';

describe('refresh cookie', () => {
  it('is HttpOnly, Secure, SameSite=Strict, scoped to /v1/auth and expires with the token', () => {
    const now = Date.UTC(2026, 9, 6, 12, 0, 0);

    const header = refreshCookie(TOKEN, now / 1000 + 30 * 86400, now);

    const [pair, ...attrs] = header.split('; ');
    expect(pair).toBe(`wt_refresh=${TOKEN}`);
    expect(attrs.sort()).toEqual(['HttpOnly', 'Max-Age=2592000', 'Path=/v1/auth', 'Secure', 'SameSite=Strict'].sort());
  });

  it('refuses a value that could add attributes or a second cookie', () => {
    expect(() => refreshCookie('x; Domain=evil.example', 2_000_000_000, 0)).toThrow();
    expect(() => refreshCookie('', 2_000_000_000, 0)).toThrow();
  });

  it('is cleared with the same scope and a zero lifetime', () => {
    const [pair, ...attrs] = clearRefreshCookie().split('; ');

    expect(pair).toBe('wt_refresh=');
    expect(attrs.sort()).toEqual(['HttpOnly', 'Max-Age=0', 'Path=/v1/auth', 'Secure', 'SameSite=Strict'].sort());
  });

  it('is read from a Cookie header among other cookies, and absent otherwise', () => {
    expect(readRefreshCookie(`a=1; wt_refresh=${TOKEN}; b=2`)).toBe(TOKEN);
    expect(readRefreshCookie('a=1; xwt_refresh=zzz')).toBeUndefined();
    expect(readRefreshCookie(undefined)).toBeUndefined();
    expect(readRefreshCookie('wt_refresh=')).toBeUndefined();
  });

  it('marks web clients by X-Client-Type: web only', () => {
    expect(isWebClient('web')).toBe(true);
    expect(isWebClient('WEB')).toBe(true);
    expect(isWebClient('ios')).toBe(false);
    expect(isWebClient(undefined)).toBe(false);
  });
});
