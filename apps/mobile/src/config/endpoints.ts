// Where the app finds the edge service. Host addresses and ws:// vs wss:// are documented in apps/mobile/README.md.

/** Edge REST/WebSocket port on the dev machine. */
export const EDGE_DEV_PORT = 3105;

export type Platform = 'ios' | 'android' | 'web' | 'windows' | 'macos';

export interface EndpointInput {
  platform: Platform;
  /** True in Metro development builds (`__DEV__`). */
  dev: boolean;
  /** Dev only: host of the dev machine as seen from a physical device (its LAN address). */
  devHost?: string;
  /** Non-dev: public https base URL of the edge service. */
  apiUrl?: string;
}

export interface Endpoints {
  restBaseUrl: string;
  wsUrl: string;
}

export function resolveEndpoints({ platform, dev, devHost, apiUrl }: EndpointInput): Endpoints {
  if (dev) {
    // The Android emulator reaches the host machine only through 10.0.2.2; its own localhost is the emulator.
    const host = devHost || (platform === 'android' ? '10.0.2.2' : 'localhost');
    return { restBaseUrl: `http://${host}:${EDGE_DEV_PORT}`, wsUrl: `ws://${host}:${EDGE_DEV_PORT}` };
  }
  if (!apiUrl) throw new Error('EXPO_PUBLIC_API_URL is required outside development');
  if (!apiUrl.startsWith('https://')) throw new Error(`EXPO_PUBLIC_API_URL must use https, got "${apiUrl}"`);
  return { restBaseUrl: apiUrl, wsUrl: `wss://${apiUrl.slice('https://'.length)}` };
}
