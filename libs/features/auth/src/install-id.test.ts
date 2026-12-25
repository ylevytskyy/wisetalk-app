import { getInstallId } from './install-id';
import { memorySecrets } from './test-support/memory-secrets';

describe('getInstallId', () => {
  it('makes an id edge accepts as X-Client-Fingerprint: 16-128 characters of A-Z a-z 0-9 _ -', async () => {
    const id = await getInstallId(memorySecrets());

    expect(id).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });

  it('keeps the same id for the same store and makes another for another install', async () => {
    const store = memorySecrets();

    const first = await getInstallId(store);

    expect(await getInstallId(store)).toBe(first);
    expect(await getInstallId(memorySecrets())).not.toBe(first);
  });
});
