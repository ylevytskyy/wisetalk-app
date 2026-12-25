import { AppState, type AppStateStatus } from 'react-native';
import { act, render } from '@testing-library/react-native';

import { AuthProvider, useRestoreSession } from './context';
import { fakeAuth } from './test-support/fake-auth';

function Probe() {
  useRestoreSession();
  return null;
}

describe('useRestoreSession', () => {
  it('calls restore on mount and retries when AppState becomes active while signed out without a pending signup', async () => {
    let appStateListener: ((state: AppStateStatus) => void) | undefined;
    const remove = jest.fn();
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void;
      return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
    });

    let restoreCalls = 0;
    const auth = fakeAuth({ status: 'signedOut' }, { restore: async () => { restoreCalls += 1; } });

    const screen = render(
      <AuthProvider service={auth}>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => undefined);
    expect(restoreCalls).toBe(1);

    await act(async () => {
      appStateListener?.('background');
    });
    expect(restoreCalls).toBe(1);

    await act(async () => {
      appStateListener?.('active');
    });
    expect(restoreCalls).toBe(2);

    screen.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('does not retry restore when already signed in or when a signup is in progress', async () => {
    let appStateListener: ((state: AppStateStatus) => void) | undefined;
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });

    let restoreCalls = 0;
    const auth = fakeAuth({ status: 'signedIn' }, { restore: async () => { restoreCalls += 1; } });
    render(
      <AuthProvider service={auth}>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => undefined);
    expect(restoreCalls).toBe(1);

    await act(async () => {
      appStateListener?.('active');
    });
    expect(restoreCalls).toBe(1);

    // Signed out, but user has already started signup (pendingPhone is set).
    await act(async () => auth.set({ status: 'signedOut', pendingPhone: '+380671234567' }));
    await act(async () => {
      appStateListener?.('active');
    });
    expect(restoreCalls).toBe(1);

    spy.mockRestore();
  });

  it('retries restore on web online and visibilitychange events and cleans up listeners on unmount', async () => {
    const winListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const fakeWindow = {
      addEventListener: (type: string, fn: () => void) => {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        winListeners.get(type)?.delete(fn);
      },
    };
    const fakeDocument = {
      visibilityState: 'visible',
      addEventListener: (type: string, fn: () => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        docListeners.get(type)?.delete(fn);
      },
    };
    const prevWindow = (globalThis as Record<string, unknown>)['window'];
    const prevDocument = (globalThis as Record<string, unknown>)['document'];
    (globalThis as Record<string, unknown>)['window'] = fakeWindow;
    (globalThis as Record<string, unknown>)['document'] = fakeDocument;

    try {
      let restoreCalls = 0;
      const auth = fakeAuth({ status: 'signedOut' }, { restore: async () => { restoreCalls += 1; } });
      const screen = render(
        <AuthProvider service={auth}>
          <Probe />
        </AuthProvider>,
      );
      await act(async () => undefined);
      expect(restoreCalls).toBe(1);

      await act(async () => {
        for (const fn of winListeners.get('online') ?? []) fn();
      });
      expect(restoreCalls).toBe(2);

      fakeDocument.visibilityState = 'hidden';
      await act(async () => {
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
      });
      expect(restoreCalls).toBe(2);

      fakeDocument.visibilityState = 'visible';
      await act(async () => {
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
      });
      expect(restoreCalls).toBe(3);

      screen.unmount();
      expect(winListeners.get('online')?.size ?? 0).toBe(0);
      expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>)['window'] = prevWindow;
      (globalThis as Record<string, unknown>)['document'] = prevDocument;
    }
  });
});
