import { ApiError } from '@wisetalk/client-api';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { PinSetupStep } from './PinSetupStep';

const fill = (pin: string, again: string) => {
  fireEvent.changeText(screen.getByLabelText('PIN, 6 digits'), pin);
  fireEvent.changeText(screen.getByLabelText('Repeat the PIN'), again);
};
const save = () => fireEvent.press(screen.getByRole('button', { name: 'Save PIN' }));

describe('PinSetupStep', () => {
  it('sets the PIN when both entries match and moves on', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    const onDone = jest.fn();
    await renderWithAuth(<PinSetupStep onDone={onDone} />, auth);

    fill('482913', '482913');
    save();

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(auth.calls.setPin).toEqual(['482913']);
  });

  it('says the PINs differ and sets nothing', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    await renderWithAuth(<PinSetupStep onDone={jest.fn()} />, auth);

    fill('482913', '482914');
    save();

    expect(await screen.findByText('The PINs do not match.')).toBeOnTheScreen();
    expect(auth.calls.setPin).toEqual([]);
  });

  it('wants all six digits', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    await renderWithAuth(<PinSetupStep onDone={jest.fn()} />, auth);

    fill('4829', '4829');
    save();

    expect(await screen.findByText('The PIN must be 6 digits.')).toBeOnTheScreen();
    expect(auth.calls.setPin).toEqual([]);
  });

  it('moves on without a PIN when skipped', async () => {
    const auth = fakeAuth({ status: 'signedIn' });
    const onDone = jest.fn();
    await renderWithAuth(<PinSetupStep onDone={onDone} />, auth);

    fireEvent.press(screen.getByRole('button', { name: 'Skip' }));

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(auth.calls.setPin).toEqual([]);
  });

  it('shows the text for a server refusal and does not move on', async () => {
    const onDone = jest.fn();
    const auth = fakeAuth({ status: 'signedIn' }, { setPin: async () => Promise.reject(new ApiError('NETWORK', 0)) });
    await renderWithAuth(<PinSetupStep onDone={onDone} />, auth);

    fill('482913', '482913');
    save();

    expect(await screen.findByText('Cannot reach the server.')).toBeOnTheScreen();
    expect(onDone).not.toHaveBeenCalled();
  });
});
