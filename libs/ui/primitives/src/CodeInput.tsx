import { Input, type InputProps } from './Input';
import { digitsOnly } from './digits';

export type CodeInputProps = Omit<InputProps, 'keyboardType' | 'inputMode' | 'maxLength' | 'secureTextEntry' | 'autoComplete' | 'textContentType'>;

const CODE_LENGTH = 6;

/** One-time code field: six digits, numeric keypad, shown in the clear, and the system may fill in a received code. */
export function CodeInput({ onChangeText, ...rest }: CodeInputProps) {
  return (
    <Input
      {...rest}
      onChangeText={(text) => onChangeText(digitsOnly(text, CODE_LENGTH))}
      keyboardType="number-pad"
      inputMode="numeric"
      maxLength={CODE_LENGTH}
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
    />
  );
}
