import { act, render } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { AuthProvider } from '../context';
import type { AuthService } from '../auth-service';
import { i18n } from '../i18n';

/** Renders `ui` in `language` (a language code, or a test locale added to the i18n instance) with `service` as its AuthService. */
export async function renderWithAuth(ui: ReactElement, service: AuthService, language = 'en') {
  await act(async () => {
    await i18n.changeLanguage(language);
  });
  return render(<AuthProvider service={service}>{ui}</AuthProvider>);
}
