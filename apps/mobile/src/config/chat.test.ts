import { resolveChatWsUrl } from './chat';

describe('resolveChatWsUrl', () => {
  it('prefers explicit EXPO_PUBLIC_WS_URL', () => {
    expect(
      resolveChatWsUrl({
        platform: 'web',
        dev: false,
        apiUrl: 'https://api.wisetalk.ua',
        wsUrl: 'wss://ws.wisetalk.ua/v1/ws',
      }),
    ).toBe('wss://ws.wisetalk.ua/v1/ws');
  });

  it('derives wss://.../v1/ws from EXPO_PUBLIC_API_URL', () => {
    expect(
      resolveChatWsUrl({
        platform: 'ios',
        dev: false,
        apiUrl: 'https://api.wisetalk.ua/',
      }),
    ).toBe('wss://api.wisetalk.ua/v1/ws');
  });

  it('uses same-origin /v1/ws for web export when no explicit URLs are set', () => {
    expect(
      resolveChatWsUrl({
        platform: 'web',
        dev: false,
        webOrigin: 'http://127.0.0.1:49999',
      }),
    ).toBe('ws://127.0.0.1:49999/v1/ws');
  });

  it('falls back to ws://127.0.0.1:4205/v1/ws when nothing is configured', () => {
    expect(resolveChatWsUrl({ platform: 'ios', dev: false })).toBe('ws://127.0.0.1:4205/v1/ws');
  });

  it('uses 10.0.2.2:4205 on Android emulator in dev', () => {
    expect(resolveChatWsUrl({ platform: 'android', dev: true })).toBe('ws://10.0.2.2:4205/v1/ws');
  });
});
