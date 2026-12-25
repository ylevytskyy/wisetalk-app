import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { APP_CONFIG, type AppConfig } from './messaging.database';

/** Owns the Valkey connection of this service (pub/sub notifications on `mailbox:<deviceId>`). */
@Injectable()
export class MessagingValkey implements OnApplicationShutdown {
  readonly client: Valkey;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createValkey(config.valkeyUrl);
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
