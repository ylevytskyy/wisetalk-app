import { Pressable, Stack, Text } from '@wisetalk/ui-primitives';

import { useAuth, useAuthState } from '../context';
import { i18n, useT } from '../i18n';

/**
 * One card per Notice that the person has not dismissed (ADR 0009): a registration attempt on their number, and, for a Device that
 * a completed re-registration revoked, the reason it was signed out. Renders nothing when there is none.
 */
export function NoticeBanner() {
  const { t, language } = useT();
  const auth = useAuth();
  const { notices } = useAuthState();
  if (notices.length === 0) return null;
  // An outcome a newer server adds has no line yet; the general one is shown instead of nothing.
  const line = (outcome: string) => (i18n.exists(`notice.outcomes.${outcome}`) ? i18n.t(`notice.outcomes.${outcome}` as 'notice.other') : t('notice.other'));

  return (
    <Stack testID="notice-banner" gap="md">
      {notices.map((notice) => (
        <Stack key={notice.id} testID={`notice-${notice.id}`} tone="surface" radius="md" padding="lg" gap="sm" accessibilityRole="alert">
          <Text>{line(notice.outcome)}</Text>
          <Text variant="caption" tone="textMuted">
            {new Date(notice.createdAt * 1000).toLocaleString(language)}
          </Text>
          <Pressable tone="plain" accessibilityLabel={t('notice.dismiss')} onPress={() => void auth.dismissNotice(notice.id)} testID={`notice-dismiss-${notice.id}`}>
            <Text tone="accent">{t('notice.dismiss')}</Text>
          </Pressable>
        </Stack>
      ))}
    </Stack>
  );
}
