import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { NoticeBanner } from './NoticeBanner';

const done = { id: 'n-1', outcome: 'REGISTRATION_COMPLETED', createdAt: 1_900_000_000 };
const pin = { id: 'n-2', outcome: 'REGISTRATION_REFUSED_INVALID_PIN', createdAt: 1_900_000_500 };

describe('NoticeBanner', () => {
  it('renders nothing when there is no Notice', async () => {
    await renderWithAuth(<NoticeBanner />, fakeAuth({ notices: [] }), 'en');

    expect(screen.queryByTestId('notice-banner')).toBeNull();
  });

  it('tells a revoked Primary, in English, that its number was registered on another phone', async () => {
    await renderWithAuth(<NoticeBanner />, fakeAuth({ notices: [done] }), 'en');

    expect(screen.getByTestId('notice-banner')).toBeOnTheScreen();
    expect(screen.getByText('Your number was registered on another phone. This device was signed out.')).toBeOnTheScreen();
  });

  it('says it in Ukrainian', async () => {
    await renderWithAuth(<NoticeBanner />, fakeAuth({ notices: [done] }), 'uk');

    expect(screen.getByText('Ваш номер зареєстровано на іншому телефоні. Цей пристрій вийшов із облікового запису.')).toBeOnTheScreen();
  });

  it('shows one line per Notice, each with its own wording', async () => {
    await renderWithAuth(<NoticeBanner />, fakeAuth({ notices: [pin, done] }), 'en');

    expect(screen.getByText('Someone tried to register your number with a wrong PIN. Nothing changed.')).toBeOnTheScreen();
    expect(screen.getByText('Your number was registered on another phone. This device was signed out.')).toBeOnTheScreen();
  });

  it('falls back to a general line for an outcome this version does not know', async () => {
    await renderWithAuth(<NoticeBanner />, fakeAuth({ notices: [{ id: 'n-9', outcome: 'SOMETHING_NEW', createdAt: 1_900_000_000 }] }), 'en');

    expect(screen.getByText('There was activity on your number.')).toBeOnTheScreen();
  });

  it('dismisses a Notice with its own button and the banner goes away', async () => {
    const auth = fakeAuth({ notices: [done] });
    await renderWithAuth(<NoticeBanner />, auth, 'en');

    fireEvent.press(screen.getByTestId('notice-dismiss-n-1'));

    expect(auth.calls.dismissed).toEqual(['n-1']);
    await waitFor(() => expect(screen.queryByTestId('notice-banner')).toBeNull());
  });
});
