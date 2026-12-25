import type { SecretStore } from '@wisetalk/client-store';

import { createProfileNameStore, profileNameKey } from './profile-name';

function memorySecrets(): SecretStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => void entries.set(key, value),
    delete: async (key) => void entries.delete(key),
  };
}

describe('createProfileNameStore', () => {
  it('has no name until one is saved', async () => {
    expect(await createProfileNameStore(memorySecrets(), 'acc-alice').get()).toBeNull();
  });

  it('keeps the saved name in secure storage', async () => {
    const secrets = memorySecrets();
    await createProfileNameStore(secrets, 'acc-alice').set('Alice');
    expect([...secrets.entries.values()]).toEqual(['Alice']);
    expect(await createProfileNameStore(secrets, 'acc-alice').get()).toBe('Alice');
  });

  it('removes the stored name when it is cleared', async () => {
    const secrets = memorySecrets();
    const store = createProfileNameStore(secrets, 'acc-alice');
    await store.set('Alice');
    await store.set(null);
    expect(secrets.entries.size).toBe(0);
    expect(await store.get()).toBeNull();
  });

  it('keeps the name of one account from showing up for another account on the same device', async () => {
    const secrets = memorySecrets();
    await createProfileNameStore(secrets, 'acc-alice').set('Alice');
    expect(await createProfileNameStore(secrets, 'acc-bob').get()).toBeNull();
  });

  it('uses a key that expo-secure-store accepts (letters, digits, dot, dash, underscore)', () => {
    expect(profileNameKey('3f2b8c1e-aaaa-bbbb-cccc-123456789abc')).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});
