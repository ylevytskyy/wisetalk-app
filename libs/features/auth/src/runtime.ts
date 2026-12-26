import { createAuthApi, createKeysApi, createNoticesApi } from '@wisetalk/client-api';
import { createKeyPackages, createLastResortKeyPackage, exportDeviceState, generateDevice, restoreDeviceState, signPublish } from '@wisetalk/client-crypto';
import { createMlsStateStore, createSecretStore } from '@wisetalk/client-store';

import { createAuthService, type AuthService } from './auth-service';
import { getInstallId } from './install-id';

export interface AuthConfig {
  /** Origin of edge; empty means the page's own origin (web served behind the same host). */
  baseUrl: string;
  clientType: 'web' | 'native';
  /** Shown to the person later in the Device list; not a secret. */
  deviceName: string;
  /** Removes every message and media file kept on this install; rejects when it could not. */
  wipeHistory: () => Promise<void>;
}

let config: AuthConfig | undefined;
let service: AuthService | undefined;
let override: AuthService | undefined;

/** Called once by the app before the first screen. Calling it again drops the service made so far. */
export function configureAuth(next: AuthConfig): void {
  config = next;
  service = undefined;
}

/** Replaces the app-wide AuthService (route tests, stories); `undefined` puts the configured one back. */
export function overrideAuthService(next: AuthService | undefined): void {
  override = next;
}

/** The app-wide AuthService on the real REST client, SecretStore and client crypto. */
export function getAuthService(): AuthService {
  if (override !== undefined) return override;
  if (config === undefined) throw new Error('features-auth: call configureAuth() before the first screen');
  const { baseUrl, clientType, deviceName, wipeHistory } = config;
  service ??= (() => {
    const secrets = createSecretStore();
    const mlsState = createMlsStateStore();
    const http = { baseUrl, clientType, fingerprint: () => getInstallId(secrets) };
    return createAuthService({
      api: createAuthApi(http),
      keys: createKeysApi(http),
      notices: createNoticesApi(http),
      crypto: { createKeyPackages, createLastResortKeyPackage, signPublish, exportDeviceState, restoreDeviceState },
      secrets,
      mlsState,
      wipeHistory,
      generateDevice,
      deviceName,
      clientType,
    });
  })();
  return service;
}
