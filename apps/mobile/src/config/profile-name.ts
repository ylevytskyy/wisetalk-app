import type { ProfileNameStore } from '@wisetalk/features-chat';

/** Secure-store key per account, so a second account on the same device does not inherit the name. */
export function profileNameKey(accountId: string): string {
  return `profile-name.${accountId}`;
}

/** Keeps the own profile name in secure storage, on this device only. */
export function createProfileNameStore(
  secrets: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void> },
  accountId: string,
): ProfileNameStore {
  const key = profileNameKey(accountId);
  return {
    get: () => secrets.get(key),
    set: async (name) => {
      if (name === null) await secrets.delete(key);
      else await secrets.set(key, name);
    },
  };
}
