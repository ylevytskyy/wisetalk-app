import { Stack, Text } from '@wisetalk/ui-primitives';
import type { ReactNode } from 'react';

import { useT } from '../i18n';
import type { ErrorKey } from './errors';

/** One screen of the sign-in flow: a padded column on the background. */
export function AuthScreen({ testID, children }: { testID: string; children: ReactNode }) {
  return (
    <Stack testID={testID} tone="background" padding="xl" gap="lg" grow>
      {children}
    </Stack>
  );
}

/** The failure line under a form. Announced to screen readers when it appears. */
export function ErrorLine({ error }: { error: ErrorKey | undefined }) {
  const { t } = useT();
  if (error === undefined) return null;
  return (
    <Text tone="danger" accessibilityRole="alert" accessibilityLiveRegion="polite" testID="auth-error">
      {t(`errors.${error}`)}
    </Text>
  );
}
