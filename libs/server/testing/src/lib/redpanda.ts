import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RedpandaContainer } from '@testcontainers/redpanda';

const run = promisify(execFile);

// Same image as infra/docker-compose.yml.
export const REDPANDA_IMAGE = 'redpandadata/redpanda:v26.2.3';

export interface TestRedpanda {
  /** Bootstrap servers as a list, reachable from the host. */
  brokers: string[];
  /** Freezes the broker process (docker pause): connections hang, nothing is lost. */
  pause(): Promise<void>;
  unpause(): Promise<void>;
  stop(): Promise<void>;
}

export async function startRedpanda(): Promise<TestRedpanda> {
  const container = await new RedpandaContainer(REDPANDA_IMAGE).start();
  const id = container.getId();
  let paused = false;
  return {
    brokers: [container.getBootstrapServers()],
    async pause() {
      await run('docker', ['pause', id]);
      paused = true;
    },
    async unpause() {
      await run('docker', ['unpause', id]);
      paused = false;
    },
    async stop() {
      if (paused) await run('docker', ['unpause', id]).catch(() => undefined);
      await container.stop();
    },
  };
}
