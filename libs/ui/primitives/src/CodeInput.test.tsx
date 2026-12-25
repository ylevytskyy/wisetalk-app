import { act, render, screen } from '@testing-library/react-native';

import { CodeInput } from './CodeInput';

const field = () => screen.getByLabelText('Code');
const type = (text: string) => act(() => field().props.onChangeText(text));

describe('CodeInput', () => {
  it('asks for the numeric keypad and lets the system fill in a received code', () => {
    render(<CodeInput accessibilityLabel="Code" value="" onChangeText={jest.fn()} />);

    expect(field().props).toMatchObject({ keyboardType: 'number-pad', inputMode: 'numeric', autoComplete: 'one-time-code', textContentType: 'oneTimeCode', maxLength: 6 });
  });

  it('reports digits only', () => {
    const onChangeText = jest.fn();
    render(<CodeInput accessibilityLabel="Code" value="" onChangeText={onChangeText} />);

    type('12 a-34');

    expect(onChangeText).toHaveBeenCalledWith('1234');
  });

  it('stops at six digits', () => {
    const onChangeText = jest.fn();
    render(<CodeInput accessibilityLabel="Code" value="" onChangeText={onChangeText} />);

    type('123456789');

    expect(onChangeText).toHaveBeenCalledWith('123456');
  });

  it('shows the typed code in the clear', () => {
    render(<CodeInput accessibilityLabel="Code" value="123" onChangeText={jest.fn()} />);

    expect(field().props.secureTextEntry).toBeFalsy();
    expect(screen.getByDisplayValue('123')).toBeOnTheScreen();
  });
});
