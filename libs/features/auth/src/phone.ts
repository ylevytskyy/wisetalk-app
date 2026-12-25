const E164 = /^\+\d{8,15}$/;

/** The same checks edge makes before any provider is called (apps/edge/src/auth/auth.controller.ts), so a typo is caught offline. */
export function validatePhone(phone: string): 'INVALID_PHONE' | 'UNSUPPORTED_REGION' | null {
  if (!E164.test(phone)) return 'INVALID_PHONE';
  if (!phone.startsWith('+380')) return 'UNSUPPORTED_REGION';
  return null;
}
