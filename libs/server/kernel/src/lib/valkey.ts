import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';

/** Valkey client (ioredis speaks the Valkey protocol). */
export type Valkey = Redis;

/**
 * Connects to Valkey at `url` (`redis://[:password@]host:port`). Commands fail fast (two retries) instead of queueing
 * forever while the server is away. Connection errors are logged by class only: the URL carries the password.
 */
export function createValkey(url: string): Valkey {
  const client = new Redis(url, { maxRetriesPerRequest: 2 });
  client.on('error', (err: Error) => new Logger('valkey').error(`connection error: ${err.name}`));
  return client;
}
