import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { APP_CONFIG, type AppConfig } from './media.database';

/** Owns the Valkey connection of `svc-media` (per-Account daily upload quota). */
@Injectable()
export class MediaValkey implements OnApplicationShutdown {
  readonly client: Valkey;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createValkey(config.valkeyUrl);
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
