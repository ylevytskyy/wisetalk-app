import { renderRouter, screen, within } from 'expo-router/testing-library';
import { KeyboardAvoidingView, Text } from 'react-native';

import Layout from '../app/_layout';
import Index from '../app/index';
import { useKeyTopUp } from '@wisetalk/features-auth';

jest.mock('@wisetalk/features-auth', () => ({ ...jest.requireActual('@wisetalk/features-auth'), useKeyTopUp: jest.fn() }));

describe('root route', () => {
  it('sends a visitor of / to the phone screen', async () => {
    const app = renderRouter({ _layout: Layout, index: Index, '(auth)/phone': () => <Text>phone screen</Text> });

    expect(await screen.findByText('phone screen')).toBeTruthy();
    expect(app.getPathname()).toBe('/phone');
  });

  it('starts the KeyPackage top-up from the root layout, so it runs on every start whichever route opens', async () => {
    renderRouter({ _layout: Layout, index: Index, '(auth)/phone': () => <Text>phone screen</Text> });

    await screen.findByText('phone screen');
    expect(useKeyTopUp).toHaveBeenCalled();
  });

  it('lifts every screen above the iOS keyboard, measured inside the safe area so the bottom inset is not added twice', async () => {
    renderRouter({ _layout: Layout, index: Index, '(auth)/phone': () => <Text>phone screen</Text> });

    await screen.findByText('phone screen');
    const avoider = within(screen.getByTestId('safe-area-root')).getByTestId('keyboard-avoider');
    expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe('padding');
    expect(within(avoider).getByText('phone screen')).toBeTruthy();
  });
});
