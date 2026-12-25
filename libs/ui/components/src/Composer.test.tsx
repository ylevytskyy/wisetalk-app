import { Text } from '@wisetalk/ui-primitives';
import { themes } from '@wisetalk/ui-tokens';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { Composer } from './Composer';

describe('Composer', () => {
  it('calls onSend once when Send is pressed with text', () => {
    const onSend = jest.fn();
    render(<Composer value="Hello" onChangeText={() => {}} onSend={onSend} />);

    fireEvent.press(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('disables Send and ignores presses while the text is empty or only spaces', () => {
    const onSend = jest.fn();
    const { rerender } = render(<Composer value="" onChangeText={() => {}} onSend={onSend} />);
    const send = () => screen.getByRole('button', { name: 'Send' });

    expect(send().props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(send());
    rerender(<Composer value="   " onChangeText={() => {}} onSend={onSend} />);
    expect(send().props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(send());

    expect(onSend).not.toHaveBeenCalled();
  });

  it('enables Send in the accent token once there is text', () => {
    render(<Composer value="Hi" onChangeText={() => {}} onSend={() => {}} />);

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.props.accessibilityState).toMatchObject({ disabled: false });
    expect(send).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('reports typed text through onChangeText on a labelled field', () => {
    const onChangeText = jest.fn();
    render(<Composer value="" onChangeText={onChangeText} onSend={() => {}} />);

    fireEvent.changeText(screen.getByLabelText('Message'), 'Hey');

    expect(onChangeText).toHaveBeenCalledWith('Hey');
  });

  it('shows the placeholder and the value in the field', () => {
    render(<Composer value="Draft" onChangeText={() => {}} onSend={() => {}} placeholder="Write a message" />);

    expect(screen.getByLabelText('Message').props.value).toBe('Draft');
    expect(screen.getByLabelText('Message').props.placeholder).toBe('Write a message');
  });

  it('puts the whole composer on the surface token with the md padding and sm gap', () => {
    render(<Composer value="" onChangeText={() => {}} onSend={() => {}} testID="composer" />);

    expect(screen.getByTestId('composer')).toHaveStyle({
      backgroundColor: themes.light.colors.surface,
      padding: themes.light.spacing.md,
      gap: themes.light.spacing.sm,
    });
  });

  it('turns the whole composer off when disabled', () => {
    const onSend = jest.fn();
    render(<Composer value="Hi" onChangeText={() => {}} onSend={onSend} disabled />);

    fireEvent.press(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message').props.editable).toBe(false);
  });

  it('lets the field grow to fill the row while Send keeps its own width', () => {
    render(<Composer value="" onChangeText={() => {}} onSend={() => {}} />);

    expect(screen.getByLabelText('Message')).toHaveStyle({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
    expect(screen.getByRole('button', { name: 'Send' }).props.style.flexGrow).toBeUndefined();
  });

  it('takes the field label and the Send label from props, defaulting to English', () => {
    render(<Composer value="Hi" onChangeText={() => {}} onSend={() => {}} inputLabel="Nachricht" sendLabel="Senden" />);

    expect(screen.getByLabelText('Nachricht')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Senden' })).toBeTruthy();
    expect(screen.getByText('Senden')).toBeTruthy();
    expect(screen.queryByLabelText('Message')).toBeNull();
  });

  it('renders an optional leadingSlot before the input', () => {
    render(
      <Composer
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        leadingSlot={<Text testID="attach-slot">+</Text>}
      />,
    );

    expect(screen.getByTestId('attach-slot')).toBeTruthy();
  });
});
