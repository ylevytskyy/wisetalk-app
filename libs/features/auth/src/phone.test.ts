import { validatePhone } from './phone';

describe('validatePhone', () => {
  it('accepts a +380 number of 12 digits', () => {
    expect(validatePhone('+380501234567')).toBeNull();
  });

  it('answers INVALID_PHONE for text that is not E.164', () => {
    for (const bad of ['', '0501234567', '+38050', '+3805012345678901', '380501234567']) {
      expect(validatePhone(bad)).toBe('INVALID_PHONE');
    }
  });

  it('answers UNSUPPORTED_REGION for a valid number outside +380, as edge does before any provider call', () => {
    expect(validatePhone('+48501234567')).toBe('UNSUPPORTED_REGION');
  });
});
