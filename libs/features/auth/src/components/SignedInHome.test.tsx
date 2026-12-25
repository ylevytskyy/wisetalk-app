import { screen } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { SignedInHome } from './SignedInHome';

describe('SignedInHome', () => {
  it('says the person is signed in and which Device is registered, in English', async () => {
    await renderWithAuth(<SignedInHome />, fakeAuth({ status: 'signedIn', deviceId: 'dev-42' }), 'en');

    expect(screen.getByText('You are signed in')).toBeOnTheScreen();
    expect(screen.getByText('Device dev-42')).toBeOnTheScreen();
  });

  it('says it in Ukrainian', async () => {
    await renderWithAuth(<SignedInHome />, fakeAuth({ status: 'signedIn', deviceId: 'dev-42' }), 'uk');

    expect(screen.getByText('Ви увійшли')).toBeOnTheScreen();
    expect(screen.getByText('Пристрій dev-42')).toBeOnTheScreen();
  });

  it('shows the PIN reminder when it is due', async () => {
    await renderWithAuth(<SignedInHome />, fakeAuth({ status: 'signedIn', deviceId: 'dev-42', pinSet: true, pinReminderDue: true }), 'en');

    expect(screen.getByText('PIN reminder')).toBeOnTheScreen();
  });

  it('shows a Notice about an attempt on the number', async () => {
    const notice = { id: 'n-2', outcome: 'REGISTRATION_REFUSED_INVALID_PIN', createdAt: 1_900_000_000 };
    await renderWithAuth(<SignedInHome />, fakeAuth({ status: 'signedIn', deviceId: 'dev-42', notices: [notice] }), 'en');

    expect(screen.getByTestId('notice-banner')).toBeOnTheScreen();
  });
});
