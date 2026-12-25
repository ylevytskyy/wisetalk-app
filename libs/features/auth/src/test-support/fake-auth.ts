import type { AuthService, AuthState } from '../auth-service';

export type FakeAuth = AuthService & {
  calls: { requestCode: string[]; verifyCode: Array<{ code: string; pin?: string }>; setPin: string[]; confirmPin: string[]; deferred: number; cancelled: number; topUps: number; dismissed: string[] };
  set(patch: Partial<AuthState>): void;
};

/** An AuthService whose methods record their calls and succeed unless `over` says otherwise. */
export function fakeAuth(initial: Partial<AuthState> = {}, over: Partial<AuthService> = {}): FakeAuth {
  let state: AuthState = { status: 'signedOut', pinSet: false, pinReminderDue: false, notices: [], ...initial };
  const listeners = new Set<() => void>();
  const calls: FakeAuth['calls'] = { requestCode: [], verifyCode: [], setPin: [], confirmPin: [], deferred: 0, cancelled: 0, topUps: 0, dismissed: [] };
  const set = (patch: Partial<AuthState>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  return {
    calls,
    set,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    restore: async () => undefined,
    requestCode: async (phone) => {
      calls.requestCode.push(phone);
      set({ pendingPhone: phone });
    },
    verifyCode: async (code, pin) => {
      calls.verifyCode.push({ code, ...(pin === undefined ? {} : { pin }) });
      set({ status: 'signedIn', pendingPhone: undefined, deviceId: 'dev-1', accountId: 'acc-1' });
    },
    cancelSignup: () => {
      calls.cancelled += 1;
      set({ pendingPhone: undefined });
    },
    setPin: async (pin) => {
      calls.setPin.push(pin);
      set({ pinSet: true });
    },
    confirmPin: async (pin) => {
      calls.confirmPin.push(pin);
      set({ pinReminderDue: false });
    },
    deferPinReminder: async () => {
      calls.deferred += 1;
      set({ pinReminderDue: false });
    },
    topUpKeys: async () => {
      calls.topUps += 1;
    },
    dismissNotice: async (id) => {
      calls.dismissed.push(id);
      set({ notices: state.notices.filter((n) => n.id !== id) });
    },
    getAccessToken: async () => 'test-access-token',
    adoptLinkedSession: async ({ accountId, deviceId }) => {
      set({ status: 'signedIn', pendingPhone: undefined, accountId, deviceId, notices: [] });
    },
    clearSession: async () => {
      set({ status: 'signedOut', pendingPhone: undefined, accountId: undefined, deviceId: undefined, notices: [] });
    },
    ...over,
  };
}
