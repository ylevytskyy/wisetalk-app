import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import type { AuthService, AuthState } from './auth-service';
import { getAuthService } from './runtime';

const AuthContext = createContext<AuthService | undefined>(undefined);

/** Gives the screens below it another AuthService than the configured one (tests, stories). */
export function AuthProvider({ service, children }: { service: AuthService; children: ReactNode }) {
  return <AuthContext.Provider value={service}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthService {
  return useContext(AuthContext) ?? getAuthService();
}

export function useAuthState(): AuthState {
  const service = useAuth();
  return useSyncExternalStore(service.subscribe, service.getState);
}

/**
 * Signs the person in again from the stored session when the first screen mounts, and retries when the app returns to
 * foreground or regains connectivity after a transient failure (offline / server unreachable) so the person does not
 * accidentally re-register and revoke their own Device.
 */
export function useRestoreSession(): void {
  const service = useAuth();
  useEffect(() => {
    void service.restore();
    const retryIfNeeded = () => {
      const { status, pendingPhone } = service.getState();
      if (status !== 'signedIn' && pendingPhone === undefined) void service.restore();
    };
    const onAppState = (next: AppStateStatus) => {
      if (next === 'active') retryIfNeeded();
    };
    const appStateSub = AppState.addEventListener?.('change', onAppState);
    const win = typeof globalThis !== 'undefined' ? (globalThis as { window?: { addEventListener?: (t: string, fn: () => void) => void; removeEventListener?: (t: string, fn: () => void) => void } }).window : undefined;
    const doc = typeof globalThis !== 'undefined' ? (globalThis as { document?: { visibilityState?: string; addEventListener?: (t: string, fn: () => void) => void; removeEventListener?: (t: string, fn: () => void) => void } }).document : undefined;
    const onVisibility = () => {
      if (doc?.visibilityState === 'visible') retryIfNeeded();
    };
    win?.addEventListener?.('online', retryIfNeeded);
    doc?.addEventListener?.('visibilitychange', onVisibility);
    return () => {
      appStateSub?.remove();
      win?.removeEventListener?.('online', retryIfNeeded);
      doc?.removeEventListener?.('visibilitychange', onVisibility);
    };
  }, [service]);
}

/**
 * Keeps the Device's KeyPackage pool full: once per sign-in (at start when a session is restored, or right after signup), asks
 * the AuthService to top it up to 100 when fewer than 25 remain. A failure (offline, server down) is dropped; the next start tries
 * again. It listens to the service from an effect instead of rendering from its state: the root layout runs it, and a render-time
 * subscription there raced the restore started by the child layouts ("state update on a component that hasn't mounted yet").
 */
export function useKeyTopUp(): void {
  const service = useAuth();
  useEffect(() => {
    let asked = false;
    const check = () => {
      if (service.getState().status !== 'signedIn') {
        asked = false;
        return;
      }
      if (asked) return;
      asked = true;
      service.topUpKeys().catch(() => undefined);
    };
    check();
    return service.subscribe(check);
  }, [service]);
}
