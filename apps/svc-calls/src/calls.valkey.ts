import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { APP_CONFIG, type AppConfig } from './calls.database';

/** Owns the Valkey connection of `svc-calls` (busy locks + `call:<deviceId>` pub/sub). */
@Injectable()
export class CallsValkey implements OnApplicationShutdown {
  readonly client: Valkey;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createValkey(config.valkeyUrl);
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
