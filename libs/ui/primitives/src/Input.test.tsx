import { themes } from '@wisetalk/ui-tokens';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Input } from './Input';

// fireEvent walks up to composite parents, so it would find `onChangeText`/`onFocus` on <Input> itself even if
// Input never wired them to the native field. Handlers are therefore called on the host TextInput's own props.
const field = () => screen.getByLabelText('Message');

describe('Input', () => {
  it('reports typed text through onChangeText and shows the controlled value', () => {
    const onChangeText = jest.fn();
    render(<Input accessibilityLabel="Message" value="hel" onChangeText={onChangeText} />);

    act(() => field().props.onChangeText('hello'));

    expect(onChangeText).toHaveBeenCalledTimes(1);
    expect(onChangeText).toHaveBeenCalledWith('hello');
    expect(screen.getByDisplayValue('hel')).toBeOnTheScreen();
  });

  it('draws the border in the border color at rest and the accent color while focused', () => {
    const onFocus = jest.fn();
    const onBlur = jest.fn();
    render(<Input accessibilityLabel="Message" value="" onChangeText={jest.fn()} onFocus={onFocus} onBlur={onBlur} />);
    expect(field()).toHaveStyle({ borderColor: themes.light.colors.border });

    act(() => field().props.onFocus({}));
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(field()).toHaveStyle({ borderColor: themes.light.colors.accent });

    act(() => field().props.onBlur({}));
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(field()).toHaveStyle({ borderColor: themes.light.colors.border });
  });

  it('is not editable, ignores typing and exposes accessibilityState.disabled when disabled', () => {
    const onChangeText = jest.fn();
    render(<Input accessibilityLabel="Message" value="" disabled onChangeText={onChangeText} />);
    const input = screen.getByLabelText('Message');

    fireEvent.changeText(input, 'x');

    expect(onChangeText).not.toHaveBeenCalled();
    expect(input.props.editable).toBe(false);
    expect(input.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('takes text color, padding, radius and type size from tokens', () => {
    render(<Input accessibilityLabel="Message" value="" onChangeText={jest.fn()} />);

    expect(screen.getByLabelText('Message')).toHaveStyle({
      color: themes.light.colors.textPrimary,
      backgroundColor: themes.light.colors.surface,
      paddingHorizontal: themes.light.spacing.md,
      borderRadius: themes.light.radius.md,
      fontSize: themes.light.typography.body.fontSize,
    });
  });

  it('grows and shrinks inside a row for grow, and sets no flex properties otherwise', () => {
    const { rerender } = render(<Input accessibilityLabel="Message" value="" onChangeText={() => {}} grow />);

    expect(field()).toHaveStyle({ flexGrow: 1, flexShrink: 1, minWidth: 0 });

    rerender(<Input accessibilityLabel="Message" value="" onChangeText={() => {}} />);

    expect(field().props.style.flexGrow).toBeUndefined();
  });
});

describe('Input forwarded text field props', () => {
  it('passes keyboard, length, secrecy, autofill and submit props to the native field', () => {
    const onSubmitEditing = jest.fn();
    render(
      <Input
        accessibilityLabel="Message"
        value=""
        onChangeText={jest.fn()}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={6}
        secureTextEntry
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={onSubmitEditing}
      />,
    );

    expect(field().props).toMatchObject({
      keyboardType: 'number-pad',
      inputMode: 'numeric',
      maxLength: 6,
      secureTextEntry: true,
      autoComplete: 'one-time-code',
      textContentType: 'oneTimeCode',
      autoFocus: true,
      returnKeyType: 'done',
      onSubmitEditing,
    });
  });
});
