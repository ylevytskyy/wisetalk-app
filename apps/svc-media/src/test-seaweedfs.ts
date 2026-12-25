import { GenericContainer, Wait } from 'testcontainers';

// Same image as infra/docker-compose.yml.
export const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.48';

export interface TestSeaweedFs {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  stop(): Promise<void>;
}

export async function startSeaweedFs(): Promise<TestSeaweedFs> {
  const accessKeyId = 'test-s3-access';
  const secretAccessKey = 'test-s3-secret';
  const container = await new GenericContainer(SEAWEEDFS_IMAGE)
    .withCommand(['server', '-dir=/data', '-ip.bind=0.0.0.0', '-s3', '-s3.port=8333', '-master.volumeSizeLimitMB=256'])
    .withEnvironment({
      AWS_ACCESS_KEY_ID: accessKeyId,
      AWS_SECRET_ACCESS_KEY: secretAccessKey,
    })
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(120_000)
    .start();

  const endpoint = `http://${container.getHost()}:${container.getMappedPort(8333)}`;
  // Wait briefly until the S3 HTTP gateway answers (SeaweedFS initializes master + volume + filer + s3).
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${endpoint}/status`, { signal: AbortSignal.timeout(2000) });
      if (res.status > 0) break;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    endpoint,
    accessKeyId,
    secretAccessKey,
    region: 'us-east-1',
    async stop() {
      await container.stop();
    },
  };
}
