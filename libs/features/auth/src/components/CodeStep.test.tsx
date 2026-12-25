import { ApiError } from '@wisetalk/client-api';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { CodeStep } from './CodeStep';

const enterCode = (code: string) => fireEvent.changeText(screen.getByLabelText('Verification code'), code);
const confirm = () => fireEvent.press(screen.getByRole('button', { name: 'Confirm' }));

describe('CodeStep', () => {
  it('names the number the code went to', async () => {
    await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={jest.fn()} />, fakeAuth({ pendingPhone: '+380501234567' }));

    expect(screen.getByText('We sent a code to +380501234567.')).toBeOnTheScreen();
  });

  it('registers the Device with the typed code and moves on', async () => {
    const auth = fakeAuth({ pendingPhone: '+380501234567' });
    const onRegistered = jest.fn();
    await renderWithAuth(<CodeStep onRegistered={onRegistered} onBack={jest.fn()} />, auth);

    enterCode('123456');
    confirm();

    await waitFor(() => expect(onRegistered).toHaveBeenCalledTimes(1));
    expect(auth.calls.verifyCode).toEqual([{ code: '123456' }]);
  });

  it('shows the localized text of the server code for a wrong code and stays on the step', async () => {
    const onRegistered = jest.fn();
    const auth = fakeAuth({ pendingPhone: '+380501234567' }, { verifyCode: async () => Promise.reject(new ApiError('INVALID_CODE', 400)) });
    await renderWithAuth(<CodeStep onRegistered={onRegistered} onBack={jest.fn()} />, auth);

    enterCode('000000');
    confirm();

    expect(await screen.findByText('The code is wrong or has expired.')).toBeOnTheScreen();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('shows the Ukrainian text of the wrong-code error in Ukrainian', async () => {
    const auth = fakeAuth({ pendingPhone: '+380501234567' }, { verifyCode: async () => Promise.reject(new ApiError('INVALID_CODE', 400)) });
    await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={jest.fn()} />, auth, 'uk');

    fireEvent.changeText(screen.getByLabelText('Код підтвердження'), '000000');
    fireEvent.press(screen.getByRole('button', { name: 'Підтвердити' }));

    expect(await screen.findByText('Код неправильний або застарів.')).toBeOnTheScreen();
  });

  describe('when the number has a Registration Lock', () => {
    function lockedAuth() {
      let tries = 0;
      return fakeAuth(
        { pendingPhone: '+380501234567' },
        {
          verifyCode: async (_code, pin) => {
            tries += 1;
            if (pin === undefined) throw new ApiError('PIN_REQUIRED', 403);
            if (pin !== '482913') throw new ApiError(tries > 3 ? 'REGISTRATION_LOCKED' : 'INVALID_PIN', tries > 3 ? 423 : 403);
          },
        },
      );
    }

    it('asks for the PIN when the server says PIN_REQUIRED and keeps the code field out of the way', async () => {
      await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={jest.fn()} />, lockedAuth());

      enterCode('123456');
      confirm();

      expect(await screen.findByLabelText('Registration PIN')).toBeOnTheScreen();
      expect(screen.getByText('This number is protected by a PIN. Enter it to continue.')).toBeOnTheScreen();
      expect(screen.queryByText('A registration PIN is required.')).toBeNull();
    });

    it('sends the same code with the PIN and moves on when it is right', async () => {
      const auth = lockedAuth();
      const verify = jest.spyOn(auth, 'verifyCode');
      const onRegistered = jest.fn();
      await renderWithAuth(<CodeStep onRegistered={onRegistered} onBack={jest.fn()} />, auth);
      enterCode('123456');
      confirm();
      fireEvent.changeText(await screen.findByLabelText('Registration PIN'), '482913');

      fireEvent.press(screen.getByRole('button', { name: 'Continue' }));

      await waitFor(() => expect(onRegistered).toHaveBeenCalledTimes(1));
      expect(verify.mock.calls).toEqual([['123456', undefined], ['123456', '482913']]);
    });

    it('says the PIN is wrong and lets the person try again', async () => {
      const onRegistered = jest.fn();
      await renderWithAuth(<CodeStep onRegistered={onRegistered} onBack={jest.fn()} />, lockedAuth());
      enterCode('123456');
      confirm();
      fireEvent.changeText(await screen.findByLabelText('Registration PIN'), '111111');

      fireEvent.press(screen.getByRole('button', { name: 'Continue' }));

      expect(await screen.findByText('The PIN is wrong.')).toBeOnTheScreen();
      expect(onRegistered).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Registration PIN')).toBeOnTheScreen();
    });

    it('says registration is locked when the server reports REGISTRATION_LOCKED', async () => {
      await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={jest.fn()} />, lockedAuth());
      enterCode('123456');
      confirm();
      fireEvent.changeText(await screen.findByLabelText('Registration PIN'), '111111');
      for (let i = 0; i < 3; i++) {
        fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
        await screen.findByText(i < 2 ? 'The PIN is wrong.' : 'Registration is locked for a while after too many wrong PINs.');
      }
      expect(screen.getByText('Registration is locked for a while after too many wrong PINs.')).toBeOnTheScreen();
    });
  });

  it('forgets the pending number and goes back when the person wants to change it', async () => {
    const auth = fakeAuth({ pendingPhone: '+380501234567' });
    const onBack = jest.fn();
    await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={onBack} />, auth);

    fireEvent.press(screen.getByRole('button', { name: 'Change number' }));

    expect(auth.calls.cancelled).toBe(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
