import { DEFAULT_INVITE_BASE_URL, JoinInviteScreen } from '@wisetalk/features-groups';
import * as Linking from 'expo-linking';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Platform } from 'react-native';

function extractFragment(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  const idx = rawUrl.indexOf('#');
  return idx >= 0 ? rawUrl.slice(idx + 1) : '';
}

export default function JoinInviteRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string | string[]; metaKey?: string | string[] }>();
  const token = Array.isArray(params.token) ? (params.token[0] ?? '') : (params.token ?? '');
  const paramMetaKey = Array.isArray(params.metaKey) ? (params.metaKey[0] ?? '') : (params.metaKey ?? '');
  const incomingUrl = Linking.useURL();

  const inviteUrl = useMemo(() => {
    let fragment = paramMetaKey;
    if (!fragment && Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'location' in globalThis) {
      const loc = (globalThis as { location?: { hash?: string; href?: string } }).location;
      if (loc?.hash && loc.hash.length > 1) {
        fragment = loc.hash.slice(1);
      } else if (loc?.href) {
        fragment = extractFragment(loc.href);
      }
    }
    if (!fragment && incomingUrl) {
      fragment = extractFragment(incomingUrl);
    }
    const base = `${DEFAULT_INVITE_BASE_URL}/g/${encodeURIComponent(token)}`;
    return fragment ? `${base}#${fragment}` : base;
  }, [token, paramMetaKey, incomingUrl]);

  return (
    <JoinInviteScreen
      inviteUrl={inviteUrl}
      onBack={() => router.replace('/home')}
      onJoined={(conv) => router.replace({ pathname: '/chat/[id]', params: { id: conv.conversationId } })}
      onOpenExisting={(id) => router.replace({ pathname: '/chat/[id]', params: { id } })}
    />
  );
}
