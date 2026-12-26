import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';

/** Valkey client (ioredis speaks the Valkey protocol). */
export type Valkey = Redis;

/**
 * Connects to Valkey at `url` (`redis://[:password@]host:port`). Commands fail fast (two retries) instead of queueing
 * forever while the server is away. Connection errors are logged by class only: the URL carries the password.
 *
 * A pub/sub client passes `autoResubscribe: false` and subscribes again itself on `ready`: when the built-in resubscribe
 * fails, ioredis leaves an unhandled rejection (which stops the process) and the subscriptions are lost.
 */
export function createValkey(url: string, options: { autoResubscribe?: boolean } = {}): Valkey {
  const client = new Redis(url, { maxRetriesPerRequest: 2, autoResubscribe: options.autoResubscribe ?? true });
  client.on('error', (err: Error) => new Logger('valkey').error(`connection error: ${err.name}`));
  return client;
}
