import { ApiError, type AuthApi } from '@wisetalk/client-api';
import { createAuthService, i18n, overrideAuthService } from '@wisetalk/features-auth';
import { act, fireEvent } from '@testing-library/react-native';
import { renderRouter, screen, waitFor } from 'expo-router/testing-library';

import AppLayout from '../app/(app)/_layout';
import Home from '../app/(app)/home';
import AuthLayout from '../app/(auth)/_layout';
import Code from '../app/(auth)/code';
import Phone from '../app/(auth)/phone';
import Pin from '../app/(auth)/pin';

const routes = {
  '(auth)/_layout': AuthLayout,
  '(auth)/phone': Phone,
  '(auth)/code': Code,
  '(auth)/pin': Pin,
  '(app)/_layout': AppLayout,
  '(app)/home': Home,
};

const SESSION = { accessToken: 'at', accessExpiresAt: 4_000_000_000, refreshToken: 'rt', refreshExpiresAt: 4_000_100_000 };

function useFakeBackend(over: Partial<AuthApi> = {}, seed: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(seed));
  const calls = { requestCode: [] as string[], verify: [] as { code: string; pin?: string }[], setPin: [] as string[] };
  const api: AuthApi = {
    requestCode: async (phone) => void calls.requestCode.push(phone),
    verify: async ({ code, pin }) => {
      calls.verify.push({ code, pin });
      return { accountId: 'acc-1', deviceId: 'dev-1', session: SESSION };
    },
    refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)),
    setPin: async (_token, { pin }) => void calls.setPin.push(pin),
    verifyPin: async () => ({ pinRequired: false }),
    ...over,
  };
  overrideAuthService(
    createAuthService({
      api,
      keys: { publish: async () => ({ available: 100 }), count: async () => ({ available: 100, hasLastResort: true }) },
      notices: { list: async () => [], readFinal: async () => [] },
      crypto: {
        createKeyPackages: async (n) => Array.from({ length: n }, () => ({ bytes: Uint8Array.of(1), lastResort: false })),
        createLastResortKeyPackage: async () => ({ bytes: Uint8Array.of(2), lastResort: true }),
        signPublish: async (_keys, deviceId, packages) => ({ deviceId, packages: packages.filter((p) => !p.lastResort).map((p) => p.bytes), lastResort: Uint8Array.of(2), signature: new Uint8Array(64) }),
        exportDeviceState: async () => Uint8Array.of(87, 84, 77, 83, 1, 0, 0, 0, 0),
        restoreDeviceState: async () => undefined,
      },
      secrets: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) },
      mlsState: { save: async () => undefined, load: async () => null },
      wipeHistory: async () => undefined,
      generateDevice: async () => ({ publicKey: new Uint8Array(32).fill(1), secretKey: new Uint8Array(32).fill(2) }),
      deviceName: 'WiseTalk test',
      clientType: 'native',
    }),
  );
  return calls;
}

beforeEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});
afterEach(() => overrideAuthService(undefined));

describe('auth routes', () => {
  it('walks from the phone to the signed-in route, skipping the optional PIN', async () => {
    const calls = useFakeBackend();
    const app = renderRouter(routes, { initialUrl: '/phone' });

    fireEvent.changeText(await screen.findByLabelText('Phone number'), '+380501234567');
    fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.changeText(await screen.findByLabelText('Verification code'), '123456');
    fireEvent.press(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Protect your number with a PIN')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Skip' }));

    expect(await screen.findByText('You are signed in')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/home');
    expect(calls).toEqual({ requestCode: ['+380501234567'], verify: [{ code: '123456', pin: undefined }], setPin: [] });
  });

  it('sets the PIN on the way when asked to', async () => {
    const calls = useFakeBackend();
    renderRouter(routes, { initialUrl: '/phone' });
    fireEvent.changeText(await screen.findByLabelText('Phone number'), '+380501234567');
    fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.changeText(await screen.findByLabelText('Verification code'), '123456');
    fireEvent.press(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.changeText(await screen.findByLabelText('PIN, 6 digits'), '482913');
    fireEvent.changeText(screen.getByLabelText('Repeat the PIN'), '482913');

    fireEvent.press(screen.getByRole('button', { name: 'Save PIN' }));

    expect(await screen.findByText('You are signed in')).toBeOnTheScreen();
    expect(calls.setPin).toEqual(['482913']);
  });

  it('goes straight home after a registration that needed the PIN, without offering to set one', async () => {
    const calls = useFakeBackend({
      verify: async ({ pin }) => {
        if (pin === undefined) throw new ApiError('PIN_REQUIRED', 403);
        return { accountId: 'acc-1', deviceId: 'dev-1', session: SESSION };
      },
    });
    const app = renderRouter(routes, { initialUrl: '/phone' });
    fireEvent.changeText(await screen.findByLabelText('Phone number'), '+380501234567');
    fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.changeText(await screen.findByLabelText('Verification code'), '123456');
    fireEvent.press(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.changeText(await screen.findByLabelText('Registration PIN'), '482913');
    fireEvent.press(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('You are signed in')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/home');
    expect(screen.queryByText('Protect your number with a PIN')).not.toBeOnTheScreen();
    expect(calls.setPin).toEqual([]);
  });

  it('stays on the code screen and shows the localized text of a wrong-code error', async () => {
    useFakeBackend({ verify: async () => Promise.reject(new ApiError('INVALID_CODE', 400)) });
    const app = renderRouter(routes, { initialUrl: '/phone' });
    fireEvent.changeText(await screen.findByLabelText('Phone number'), '+380501234567');
    fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.changeText(await screen.findByLabelText('Verification code'), '000000');

    fireEvent.press(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('The code is wrong or has expired.')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/code');
  });

  it('sends a signed-out visitor of the signed-in route to the phone screen', async () => {
    useFakeBackend();
    const app = renderRouter(routes, { initialUrl: '/home' });

    await waitFor(() => expect(app.getPathname()).toBe('/phone'));
  });

  it('sends a visitor of the code screen who gave no number back to the phone screen', async () => {
    useFakeBackend();
    const app = renderRouter(routes, { initialUrl: '/code' });

    await waitFor(() => expect(app.getPathname()).toBe('/phone'));
  });

  it('shows the signed-in route to a person whose session is restored', async () => {
    useFakeBackend({ refresh: async () => SESSION }, { 'refresh-token': 'rt-stored' });
    const app = renderRouter(routes, { initialUrl: '/home' });

    expect(await screen.findByText('You are signed in')).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/home');
  });

  it('renders the phone screen in Ukrainian', async () => {
    useFakeBackend();
    await act(async () => {
      await i18n.changeLanguage('uk');
    });
    renderRouter(routes, { initialUrl: '/phone' });

    expect(await screen.findByText('Ваш номер телефону')).toBeOnTheScreen();
  });
});
