import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { APP_CONFIG, type AppConfig } from './keys.database';

/** Owns the Valkey connection of this service (claim counters). */
@Injectable()
export class KeysValkey implements OnApplicationShutdown {
  readonly client: Valkey;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createValkey(config.valkeyUrl);
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
