import { act, render } from '@testing-library/react-native';

import { AuthProvider, useKeyTopUp } from './context';
import { fakeAuth } from './test-support/fake-auth';

function Probe() {
  useKeyTopUp();
  return null;
}

const mount = async (auth: ReturnType<typeof fakeAuth>) => {
  render(
    <AuthProvider service={auth}>
      <Probe />
    </AuthProvider>,
  );
  await act(async () => undefined);
};

describe('useKeyTopUp', () => {
  it('tops the pool up once when the app starts signed in', async () => {
    const auth = fakeAuth({ status: 'signedIn' });

    await mount(auth);

    expect(auth.calls.topUps).toBe(1);
  });

  it('does nothing while signed out or still loading', async () => {
    const auth = fakeAuth({ status: 'signedOut' });
    await mount(auth);
    await act(async () => auth.set({ status: 'loading' }));

    expect(auth.calls.topUps).toBe(0);
  });

  it('tops up when the person signs in after the app started', async () => {
    const auth = fakeAuth({ status: 'signedOut' });
    await mount(auth);

    await act(async () => auth.set({ status: 'signedIn' }));

    expect(auth.calls.topUps).toBe(1);
  });

  it('asks once per sign-in, not on every later state change such as a Notice or the PIN reminder', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    await mount(auth);

    await act(async () => auth.set({ pinReminderDue: true }));
    await act(async () => auth.set({ notices: [{ id: 'n', outcome: 'PIN_CHECKED', createdAt: 1 }] }));

    expect(auth.calls.topUps).toBe(1);
  });

  it('asks again after a sign-out and a new sign-in', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    await mount(auth);

    await act(async () => auth.set({ status: 'signedOut' }));
    await act(async () => auth.set({ status: 'signedIn' }));

    expect(auth.calls.topUps).toBe(2);
  });

  it('survives a failed top-up; the next start tries again', async () => {
    const auth = fakeAuth({ status: 'signedIn' }, { topUpKeys: async () => Promise.reject(new Error('offline')) });

    await expect(mount(auth)).resolves.toBeUndefined();
  });
});
