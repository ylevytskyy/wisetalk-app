import type { ApiErrorCode } from '@wisetalk/client-api';

/**
 * Shape of a language file. `uk` and `en` are both typed with it, so a missing key in either is a compile error, and `errors` must
 * name every code the REST client can produce (plus one the screens raise themselves).
 */
export interface Resources {
  language: { label: string; uk: string; en: string };
  phone: { title: string; subtitle: string; label: string; placeholder: string; submit: string };
  code: {
    title: string;
    /** `{{phone}}` is the number the code was sent to. */
    subtitle: string;
    label: string;
    placeholder: string;
    submit: string;
    back: string;
    pinTitle: string;
    pinSubtitle: string;
    pinLabel: string;
    pinSubmit: string;
  };
  pinSetup: { title: string; subtitle: string; pinLabel: string; confirmLabel: string; submit: string; skip: string };
  pinReminder: { title: string; subtitle: string; label: string; submit: string; skip: string };
  /** `{{id}}` is the Device id. */
  home: { title: string; subtitle: string; device: string };
  /** Notices about registration attempts on the person's number (ADR 0009); `outcomes` has one line per server outcome. */
  notice: { dismiss: string; other: string; outcomes: Record<'REGISTRATION_COMPLETED' | 'REGISTRATION_REFUSED_PIN_REQUIRED' | 'REGISTRATION_REFUSED_INVALID_PIN' | 'REGISTRATION_REFUSED_LOCKED' | 'PIN_CHECKED', string> };
  errors: Record<ApiErrorCode | 'PIN_MISMATCH', string>;
}
