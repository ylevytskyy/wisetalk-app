import { Input, type InputProps } from './Input';
import { digitsOnly } from './digits';

export type PhoneInputProps = Omit<InputProps, 'keyboardType' | 'inputMode' | 'maxLength' | 'secureTextEntry' | 'autoComplete' | 'textContentType'>;

/** E.164 allows 15 digits after the plus. */
const MAX_DIGITS = 15;

/** Phone number field: phone keypad, system number suggestions, and the value is always `+` (optional) then digits. */
export function PhoneInput({ onChangeText, ...rest }: PhoneInputProps) {
  return (
    <Input
      {...rest}
      onChangeText={(text) => onChangeText(`${text.trimStart().startsWith('+') ? '+' : ''}${digitsOnly(text, MAX_DIGITS)}`)}
      keyboardType="phone-pad"
      autoComplete="tel"
      textContentType="telephoneNumber"
    />
  );
}
