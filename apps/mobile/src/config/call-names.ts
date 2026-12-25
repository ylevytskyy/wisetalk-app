import { resolvePersonName } from '@wisetalk/features-chat';

export interface CallNameConversation {
  conversationId: string;
  groupId?: string;
  kind?: string;
  peerAccountId: string;
  peerDisplayName?: string;
  group?: { title?: string; members?: readonly { accountId: string; devices: readonly { deviceId: string }[] }[] };
}

/**
 * The name to show on a call screen, or undefined when nobody can name the peer (the call screen
 * then shows its localized fallback). A group call is named after the group; a 1:1 call after the
 * peer's profile name, else the label the user gave them. An account id is never a name.
 */
export function resolveCallPeerName(
  conversations: readonly CallNameConversation[],
  conversationId: string | null,
  peerAccountId: string | null,
  profileNamesByAccount: Readonly<Record<string, string>>,
): string | undefined {
  // An exact conversation match wins. Group conversations also carry the sender's account id
  // (peerAccountId), so the account fallback only considers 1:1 conversations.
  const match =
    (conversationId !== null
      ? conversations.find((c) => c.conversationId === conversationId || c.groupId === conversationId)
      : undefined) ??
    (peerAccountId !== null
      ? conversations.find((c) => c.kind !== 'group' && c.peerAccountId === peerAccountId)
      : undefined);
  if (match?.kind === 'group') {
    return match.group?.title || match.peerDisplayName || undefined;
  }
  const accountId = match?.peerAccountId || peerAccountId;
  return resolvePersonName(accountId, { conversations, profileNamesByAccount }) ?? (match?.peerDisplayName || undefined);
}

/**
 * The name to show for one participant of a call: profile name, else the label from a 1:1
 * conversation, else undefined (the call screen shows its localized fallback). The account is
 * looked up through the group's members when only the device is known.
 */
export function resolveCallParticipantName(
  conversations: readonly CallNameConversation[],
  profileNamesByAccount: Readonly<Record<string, string>>,
  conversationId: string | null,
  participantAccountId: string | null,
  participantDeviceId: string | null,
): string | undefined {
  let accountId = participantAccountId;
  if (!accountId && conversationId && participantDeviceId) {
    const groupConv = conversations.find((c) => c.conversationId === conversationId || c.groupId === conversationId);
    accountId =
      groupConv?.group?.members?.find((m) => m.devices.some((d) => d.deviceId === participantDeviceId))?.accountId ?? null;
  }
  return resolvePersonName(accountId, { conversations, profileNamesByAccount });
}
