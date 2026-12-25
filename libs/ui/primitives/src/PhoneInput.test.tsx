import { act, render, screen } from '@testing-library/react-native';

import { PhoneInput } from './PhoneInput';

const field = () => screen.getByLabelText('Phone number');
const type = (text: string) => act(() => field().props.onChangeText(text));

describe('PhoneInput', () => {
  it('asks for the phone keypad and lets the system suggest the number', () => {
    render(<PhoneInput accessibilityLabel="Phone number" value="" onChangeText={jest.fn()} />);

    expect(field().props).toMatchObject({ keyboardType: 'phone-pad', autoComplete: 'tel', textContentType: 'telephoneNumber' });
  });

  it('reports a pasted formatted number as a plain +digits string', () => {
    const onChangeText = jest.fn();
    render(<PhoneInput accessibilityLabel="Phone number" value="" onChangeText={onChangeText} />);

    type('+380 (50) 123-45-67');

    expect(onChangeText).toHaveBeenCalledWith('+380501234567');
  });

  it('keeps a plus only at the start and drops letters', () => {
    const onChangeText = jest.fn();
    render(<PhoneInput accessibilityLabel="Phone number" value="" onChangeText={onChangeText} />);

    type('38+0a50');

    expect(onChangeText).toHaveBeenCalledWith('38050');
  });

  it('stops at the 15 digits of E.164', () => {
    const onChangeText = jest.fn();
    render(<PhoneInput accessibilityLabel="Phone number" value="" onChangeText={onChangeText} />);

    type('+1234567890123456789');

    expect(onChangeText).toHaveBeenCalledWith('+123456789012345');
  });
});
