import { ApiError } from '@wisetalk/client-api';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { PinReminder } from './PinReminder';

describe('PinReminder', () => {
  it('shows nothing while no reminder is due', async () => {
    await renderWithAuth(<PinReminder />, fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: false }));

    expect(screen.queryByText('PIN reminder')).toBeNull();
  });

  it('asks for the PIN once the interval has passed', async () => {
    await renderWithAuth(<PinReminder />, fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: true }));

    expect(screen.getByText('PIN reminder')).toBeOnTheScreen();
    expect(screen.getByLabelText('PIN')).toBeOnTheScreen();
  });

  it('can always be skipped: it records the skip and goes away without checking anything', async () => {
    const auth = fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: true });
    await renderWithAuth(<PinReminder />, auth);

    fireEvent.press(screen.getByRole('button', { name: 'Skip' }));

    await waitFor(() => expect(screen.queryByText('PIN reminder')).toBeNull());
    expect(auth.calls.deferred).toBe(1);
    expect(auth.calls.confirmPin).toEqual([]);
  });

  it('checks the typed PIN and goes away when it is right', async () => {
    const auth = fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: true });
    await renderWithAuth(<PinReminder />, auth);

    fireEvent.changeText(screen.getByLabelText('PIN'), '482913');
    fireEvent.press(screen.getByRole('button', { name: 'Check PIN' }));

    await waitFor(() => expect(screen.queryByText('PIN reminder')).toBeNull());
    expect(auth.calls.confirmPin).toEqual(['482913']);
  });

  it('says a wrong PIN is wrong, keeps asking and still allows skipping', async () => {
    const auth = fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: true }, { confirmPin: async () => Promise.reject(new ApiError('INVALID_PIN', 403)) });
    await renderWithAuth(<PinReminder />, auth);

    fireEvent.changeText(screen.getByLabelText('PIN'), '111111');
    fireEvent.press(screen.getByRole('button', { name: 'Check PIN' }));

    expect(await screen.findByText('The PIN is wrong.')).toBeOnTheScreen();
    expect(screen.getByText('PIN reminder')).toBeOnTheScreen();

    fireEvent.press(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(screen.queryByText('PIN reminder')).toBeNull());
  });

  it('appears when the reminder becomes due while the screen is open', async () => {
    const auth = fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: false });
    await renderWithAuth(<PinReminder />, auth);

    act(() => auth.set({ pinReminderDue: true }));

    expect(screen.getByText('PIN reminder')).toBeOnTheScreen();
  });
});
