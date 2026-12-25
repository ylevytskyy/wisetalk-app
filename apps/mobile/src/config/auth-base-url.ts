import type { Platform } from './endpoints';

/**
 * Where the auth REST calls go. Web uses its own origin: the refresh cookie is `SameSite=Strict` and edge has no CORS by default, so
 * the web build is served behind the same host as edge (the Playwright run does this with a proxy). Development exception: the Expo
 * web dev server is its own origin, so `webApiOrigin` (EXPO_PUBLIC_WEB_API_ORIGIN, for example http://localhost:3105) points it at
 * edge, which must then list the dev server's origin in EDGE_CORS_ORIGINS. A build that is not a development build ignores it,
 * so a variable left in a release environment can not point the app (and its refresh cookie) at another host. Native uses the edge
 * address.
 */
export function resolveAuthBaseUrl({
  platform,
  restBaseUrl,
  webApiOrigin,
  dev,
}: {
  platform: Platform;
  restBaseUrl: () => string;
  webApiOrigin?: string;
  /** `__DEV__` of the running build. */
  dev: boolean;
}): string {
  return platform === 'web' ? (dev ? (webApiOrigin ?? '') : '') : restBaseUrl();
}
