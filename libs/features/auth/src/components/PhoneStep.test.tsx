import { ApiError } from '@wisetalk/client-api';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { PhoneStep } from './PhoneStep';

const enter = (phone: string) => fireEvent.changeText(screen.getByLabelText('Phone number'), phone);
const send = () => fireEvent.press(screen.getByRole('button', { name: 'Send code' }));

describe('PhoneStep', () => {
  it('shows the Notice a revoked Device read, on the screen where it lands signed out', async () => {
    const notice = { id: 'n-1', outcome: 'REGISTRATION_COMPLETED', createdAt: 1_900_000_000 };
    await renderWithAuth(<PhoneStep onCodeSent={jest.fn()} />, fakeAuth({ notices: [notice] }));

    expect(screen.getByTestId('notice-banner')).toBeOnTheScreen();
  });

  it('asks for a code for the typed +380 number and moves on', async () => {
    const auth = fakeAuth();
    const onCodeSent = jest.fn();
    await renderWithAuth(<PhoneStep onCodeSent={onCodeSent} />, auth);

    enter('+380501234567');
    send();

    await waitFor(() => expect(onCodeSent).toHaveBeenCalledTimes(1));
    expect(auth.calls.requestCode).toEqual(['+380501234567']);
  });

  it('explains a malformed number without calling the server', async () => {
    const auth = fakeAuth();
    await renderWithAuth(<PhoneStep onCodeSent={jest.fn()} />, auth);

    enter('+38050');
    send();

    expect(await screen.findByText('Check the phone number.')).toBeOnTheScreen();
    expect(auth.calls.requestCode).toEqual([]);
  });

  it('explains a number outside +380 without calling the server', async () => {
    const auth = fakeAuth();
    await renderWithAuth(<PhoneStep onCodeSent={jest.fn()} />, auth);

    enter('+48501234567');
    send();

    expect(await screen.findByText('Only +380 numbers work for now.')).toBeOnTheScreen();
    expect(auth.calls.requestCode).toEqual([]);
  });

  it('shows the text for the code the server refused with, and stays on the step', async () => {
    const onCodeSent = jest.fn();
    const auth = fakeAuth({}, { requestCode: async () => Promise.reject(new ApiError('RATE_LIMITED', 429)) });
    await renderWithAuth(<PhoneStep onCodeSent={onCodeSent} />, auth);

    enter('+380501234567');
    send();

    expect(await screen.findByText('Too many attempts. Try again later.')).toBeOnTheScreen();
    expect(onCodeSent).not.toHaveBeenCalled();
  });

  it('shows the Ukrainian text for the same code when the language is Ukrainian', async () => {
    const auth = fakeAuth({}, { requestCode: async () => Promise.reject(new ApiError('RATE_LIMITED', 429)) });
    await renderWithAuth(<PhoneStep onCodeSent={jest.fn()} />, auth, 'uk');

    fireEvent.changeText(screen.getByLabelText('Номер телефону'), '+380501234567');
    fireEvent.press(screen.getByRole('button', { name: 'Надіслати код' }));

    expect(await screen.findByText('Забагато спроб. Спробуйте пізніше.')).toBeOnTheScreen();
  });
});
