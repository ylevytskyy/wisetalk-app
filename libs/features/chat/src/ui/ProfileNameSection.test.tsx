import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeChatEngine } from '../test-support/fake-chat-engine';
import { renderWithChat } from '../test-support/render';
import { ProfileNameSection } from './ProfileNameSection';

describe('ProfileNameSection', () => {
  it('shows the current name in the field', async () => {
    const engine = createFakeChatEngine({}, { getProfileName: async () => 'Alice' });
    await renderWithChat(<ProfileNameSection />, engine, 'en');
    await waitFor(() => expect(screen.getByTestId('profile-name-input').props.value).toBe('Alice'));
  });

  it('saves the trimmed name through the engine and confirms it', async () => {
    const engine = createFakeChatEngine();
    await renderWithChat(<ProfileNameSection />, engine, 'en');
    fireEvent.changeText(screen.getByTestId('profile-name-input'), '  Alice  ');
    fireEvent.press(screen.getByTestId('profile-name-save'));
    await waitFor(() => expect(engine.calls.setProfileName).toEqual(['Alice']));
    expect(await screen.findByTestId('profile-name-saved')).toHaveTextContent('Name saved.');
  });

  it('removes the name when the field is cleared', async () => {
    const engine = createFakeChatEngine({}, { getProfileName: async () => 'Alice' });
    await renderWithChat(<ProfileNameSection />, engine, 'en');
    await waitFor(() => expect(screen.getByTestId('profile-name-input').props.value).toBe('Alice'));
    fireEvent.changeText(screen.getByTestId('profile-name-input'), '   ');
    fireEvent.press(screen.getByTestId('profile-name-save'));
    await waitFor(() => expect(engine.calls.setProfileName).toEqual([null]));
  });

  it('rejects a name that is too long or has control characters without calling the engine', async () => {
    const engine = createFakeChatEngine();
    await renderWithChat(<ProfileNameSection />, engine, 'en');
    fireEvent.changeText(screen.getByTestId('profile-name-input'), 'x'.repeat(41));
    fireEvent.press(screen.getByTestId('profile-name-save'));
    expect(await screen.findByTestId('profile-name-error')).toHaveTextContent('Use 1 to 40 characters without control characters.');
    fireEvent.changeText(screen.getByTestId('profile-name-input'), 'bad\u0007name');
    fireEvent.press(screen.getByTestId('profile-name-save'));
    expect(engine.calls.setProfileName).toEqual([]);
  });

  it('shows an error when saving fails', async () => {
    const engine = createFakeChatEngine({}, {
      setProfileName: async () => {
        throw new Error('disk full');
      },
    });
    await renderWithChat(<ProfileNameSection />, engine, 'en');
    fireEvent.changeText(screen.getByTestId('profile-name-input'), 'Alice');
    fireEvent.press(screen.getByTestId('profile-name-save'));
    expect(await screen.findByTestId('profile-name-error')).toHaveTextContent('Could not save your name.');
    expect(screen.queryByTestId('profile-name-saved')).toBeNull();
  });

  it('is localized in Ukrainian', async () => {
    await renderWithChat(<ProfileNameSection />, createFakeChatEngine(), 'uk');
    expect(screen.getByText("Ваше ім'я")).toBeOnTheScreen();
  });
});
