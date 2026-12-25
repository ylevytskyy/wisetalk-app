import { resolveAuthBaseUrl } from './auth-base-url';

describe('resolveAuthBaseUrl', () => {
  it('uses the page origin on web, where the app is served behind the host of edge and its cookie is same-site', () => {
    expect(resolveAuthBaseUrl({ platform: 'web', restBaseUrl: () => { throw new Error('not needed on web'); } })).toBe('');
  });

  it.each(['ios', 'android'] as const)('uses the edge address from the endpoints on %s', (platform) => {
    expect(resolveAuthBaseUrl({ platform, restBaseUrl: () => 'http://10.0.2.2:3105' })).toBe('http://10.0.2.2:3105');
  });

  it('lets the web dev server call edge on its own origin when EXPO_PUBLIC_WEB_API_ORIGIN names it (edge then needs EDGE_CORS_ORIGINS)', () => {
    expect(resolveAuthBaseUrl({ platform: 'web', restBaseUrl: () => 'unused', webApiOrigin: 'http://localhost:3105', dev: true })).toBe('http://localhost:3105');
  });

  it('ignores EXPO_PUBLIC_WEB_API_ORIGIN outside a development build, so a release build never sends the refresh cookie to another origin', () => {
    expect(resolveAuthBaseUrl({ platform: 'web', restBaseUrl: () => 'unused', webApiOrigin: 'https://evil.test', dev: false })).toBe('');
  });

  it('ignores an empty web origin', () => {
    expect(resolveAuthBaseUrl({ platform: 'web', restBaseUrl: () => 'unused', webApiOrigin: '', dev: true })).toBe('');
  });

  it('does not use the web origin on native', () => {
    expect(resolveAuthBaseUrl({ platform: 'ios', restBaseUrl: () => 'http://localhost:3105', webApiOrigin: 'http://other.test' })).toBe('http://localhost:3105');
  });
});
