import type { OtpProvider } from './otp.provider';
import { ProviderChain } from './providers/chain';
import { TelegramGatewayProvider } from './providers/telegram';
import { TurboSmsProvider } from './providers/turbosms';
import { TwilioProvider } from './providers/twilio';

type Env = Record<string, string | undefined>;

function present(env: Env, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v === '' ? undefined : v;
}

/** All-or-nothing group of variables: none set -> undefined; some set -> error naming the missing variables (never values). */
function group(env: Env, names: string[]): string[] | undefined {
  const values = names.map((n) => present(env, n));
  if (values.every((v) => v === undefined)) return undefined;
  const missing = names.filter((_, i) => values[i] === undefined);
  if (missing.length > 0) throw new Error(`Incomplete OTP provider config, missing: ${missing.join(', ')}`);
  return values as string[];
}

/**
 * OTP_PROVIDER=live builds the chain Telegram -> TurboSMS -> Twilio from whichever providers have credentials in env.
 * Unset or `dev` returns undefined: the caller keeps the dev provider. Credentials are read from env only.
 */
export function selectOtpProvider(env: Env): OtpProvider | undefined {
  const mode = present(env, 'OTP_PROVIDER') ?? 'dev';
  if (mode === 'dev') return undefined;
  if (mode !== 'live') throw new Error("OTP_PROVIDER must be 'dev' or 'live'");
  const providers: OtpProvider[] = [];
  const tg = group(env, ['TELEGRAM_GATEWAY_TOKEN']);
  if (tg) providers.push(new TelegramGatewayProvider({ token: tg[0]! }));
  const ts = group(env, ['TURBOSMS_TOKEN', 'TURBOSMS_SENDER']);
  if (ts) providers.push(new TurboSmsProvider({ token: ts[0]!, sender: ts[1]! }));
  const tw = group(env, ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM']);
  if (tw) providers.push(new TwilioProvider({ accountSid: tw[0]!, authToken: tw[1]!, from: tw[2]! }));
  if (providers.length === 0) throw new Error('OTP_PROVIDER=live but no live provider credentials are set');
  return new ProviderChain(providers);
}
