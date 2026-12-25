import { resolveEndpoints } from './endpoints';

describe('resolveEndpoints', () => {
  it('points the Android emulator at the host machine through 10.0.2.2', () => {
    expect(resolveEndpoints({ platform: 'android', dev: true })).toEqual({
      restBaseUrl: 'http://10.0.2.2:3105',
      wsUrl: 'ws://10.0.2.2:3105',
    });
  });

  it('uses localhost for the iOS simulator and for web in development', () => {
    for (const platform of ['ios', 'web'] as const) {
      expect(resolveEndpoints({ platform, dev: true })).toEqual({
        restBaseUrl: 'http://localhost:3105',
        wsUrl: 'ws://localhost:3105',
      });
    }
  });

  it('lets a physical device use the LAN address of the dev machine', () => {
    expect(resolveEndpoints({ platform: 'android', dev: true, devHost: '192.168.1.20' })).toEqual({
      restBaseUrl: 'http://192.168.1.20:3105',
      wsUrl: 'ws://192.168.1.20:3105',
    });
  });

  it('uses https and wss outside development', () => {
    expect(resolveEndpoints({ platform: 'ios', dev: false, apiUrl: 'https://api.example.test' })).toEqual({
      restBaseUrl: 'https://api.example.test',
      wsUrl: 'wss://api.example.test',
    });
  });

  it('refuses a plain-http API url outside development', () => {
    expect(() => resolveEndpoints({ platform: 'ios', dev: false, apiUrl: 'http://api.example.test' })).toThrow(/https/);
  });

  it('refuses to guess an API url outside development', () => {
    expect(() => resolveEndpoints({ platform: 'ios', dev: false })).toThrow(/EXPO_PUBLIC_API_URL/);
  });
});
