import { describe, expect, it } from 'vitest';
import { ProviderChain } from './providers/chain';
import { selectOtpProvider } from './provider.config';

const LIVE_ALL = {
  OTP_PROVIDER: 'live',
  TELEGRAM_GATEWAY_TOKEN: 'a',
  TURBOSMS_TOKEN: 'b',
  TURBOSMS_SENDER: 'WiseTalk',
  TWILIO_ACCOUNT_SID: 'ACx',
  TWILIO_AUTH_TOKEN: 'c',
  TWILIO_FROM: '+15005550006',
};

describe('selectOtpProvider', () => {
  it('returns undefined (dev provider stays the default) when OTP_PROVIDER is unset', () => {
    expect(selectOtpProvider({})).toBeUndefined();
    expect(selectOtpProvider({ ...LIVE_ALL, OTP_PROVIDER: 'dev' })).toBeUndefined();
  });

  it('returns a chain when OTP_PROVIDER=live and credentials are present', () => {
    expect(selectOtpProvider(LIVE_ALL)).toBeInstanceOf(ProviderChain);
  });

  it('refuses live without any credentials', () => {
    expect(() => selectOtpProvider({ OTP_PROVIDER: 'live' })).toThrow(/no live provider credentials/i);
  });

  it('refuses a half-configured provider and names only variable names, not values', () => {
    expect(() => selectOtpProvider({ OTP_PROVIDER: 'live', TURBOSMS_TOKEN: 'secret-value' })).toThrow(/TURBOSMS_SENDER/);
    try {
      selectOtpProvider({ OTP_PROVIDER: 'live', TURBOSMS_TOKEN: 'secret-value' });
    } catch (e) {
      expect(String(e)).not.toContain('secret-value');
    }
  });

  it('refuses an unknown OTP_PROVIDER value', () => {
    expect(() => selectOtpProvider({ OTP_PROVIDER: 'lvie' })).toThrow(/OTP_PROVIDER/);
  });
});
