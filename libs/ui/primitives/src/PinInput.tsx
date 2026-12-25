import { Input, type InputProps } from './Input';
import { digitsOnly } from './digits';

export type PinInputProps = Omit<InputProps, 'keyboardType' | 'inputMode' | 'maxLength' | 'secureTextEntry' | 'autoComplete' | 'textContentType'>;

const PIN_LENGTH = 6;

/** Registration Lock PIN field: six digits, numeric keypad, masked. Autofill is off so the PIN is not offered as a received code. */
export function PinInput({ onChangeText, ...rest }: PinInputProps) {
  return (
    <Input
      {...rest}
      onChangeText={(text) => onChangeText(digitsOnly(text, PIN_LENGTH))}
      keyboardType="number-pad"
      inputMode="numeric"
      maxLength={PIN_LENGTH}
      secureTextEntry
      autoComplete="off"
    />
  );
}
