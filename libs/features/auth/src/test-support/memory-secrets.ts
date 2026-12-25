import type { SecretStore } from '@wisetalk/client-store';

/** In-memory SecretStore for tests. */
export function memorySecrets(initial: Record<string, string> = {}): SecretStore & { dump(): Record<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => void map.set(key, value),
    delete: async (key) => void map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}
