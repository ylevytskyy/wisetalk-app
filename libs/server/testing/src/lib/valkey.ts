import { ValkeyContainer } from '@testcontainers/valkey';

// Same image as infra/docker-compose.yml.
export const VALKEY_IMAGE = 'valkey/valkey:9.0.6';

export interface TestValkey {
  /** `redis://` URL with the test password, reachable from the host. */
  url: string;
  stop(): Promise<void>;
}

export async function startValkey(): Promise<TestValkey> {
  const container = await new ValkeyContainer(VALKEY_IMAGE).withPassword('test-only-valkey-password').start();
  return {
    url: container.getConnectionUrl(),
    async stop() {
      await container.stop();
    },
  };
}
