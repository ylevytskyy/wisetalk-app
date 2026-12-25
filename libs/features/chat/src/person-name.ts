export interface PersonNameSource {
  conversations: readonly { kind?: string; peerAccountId: string; peerDisplayName?: string }[];
  profileNamesByAccount: Readonly<Record<string, string>>;
}

/**
 * The name to show for a person: their profile name, else the label given to them in a 1:1
 * conversation (`peerDisplayName`), else undefined. Callers render the localized fallback; a raw
 * account ID is never a name.
 */
export function resolvePersonName(accountId: string | null | undefined, source: PersonNameSource): string | undefined {
  if (accountId === null || accountId === undefined || accountId.length === 0) return undefined;
  if (Object.prototype.hasOwnProperty.call(source.profileNamesByAccount, accountId)) {
    const profileName = source.profileNamesByAccount[accountId];
    if (profileName.length > 0) return profileName;
  }
  const label = source.conversations.find(
    (c) => c.kind !== 'group' && c.peerAccountId === accountId && c.peerDisplayName !== undefined && c.peerDisplayName.length > 0,
  )?.peerDisplayName;
  return label;
}
