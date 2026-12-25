import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';
import { ClosingPool, logIdleClientError } from '@wisetalk/server-kernel';

// Same major as infra/docker-compose.yml.
export const POSTGRES_IMAGE = 'postgres:18.6';

export interface TestPostgres {
  /** Superuser pool: for fixtures and for inspecting what a service wrote. */
  admin: pg.Pool;
  /** Connection string for a login role created by provisionServiceSchema. */
  urlFor(role: string, password: string): string;
  stop(): Promise<void>;
}

export async function startPostgres(): Promise<TestPostgres> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const admin = new ClosingPool({ connectionString: container.getConnectionUri() });
  // A dropped idle connection must not take the whole test process down.
  admin.on('error', logIdleClientError);
  return {
    admin,
    urlFor(role, password) {
      return `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
    },
    async stop() {
      await admin.end();
      await container.stop();
    },
  };
}
