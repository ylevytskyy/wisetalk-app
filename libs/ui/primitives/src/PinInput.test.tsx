import { act, render, screen } from '@testing-library/react-native';

import { PinInput } from './PinInput';

const field = () => screen.getByLabelText('PIN');
const type = (text: string) => act(() => field().props.onChangeText(text));

describe('PinInput', () => {
  it('hides what is typed and asks for the numeric keypad', () => {
    render(<PinInput accessibilityLabel="PIN" value="" onChangeText={jest.fn()} />);

    expect(field().props).toMatchObject({ secureTextEntry: true, keyboardType: 'number-pad', inputMode: 'numeric', maxLength: 6 });
  });

  it('keeps the system from suggesting or saving the PIN as a one-time code', () => {
    render(<PinInput accessibilityLabel="PIN" value="" onChangeText={jest.fn()} />);

    expect(field().props.autoComplete).not.toBe('one-time-code');
    expect(field().props.textContentType).not.toBe('oneTimeCode');
  });

  it('reports digits only, at most six', () => {
    const onChangeText = jest.fn();
    render(<PinInput accessibilityLabel="PIN" value="" onChangeText={onChangeText} />);

    type('4 8-2x9137');

    expect(onChangeText).toHaveBeenCalledWith('482913');
  });
});
