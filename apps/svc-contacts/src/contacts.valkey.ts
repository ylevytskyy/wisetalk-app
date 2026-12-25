import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { APP_CONFIG, type AppConfig } from './contacts.database';

/** Owns the Valkey connection of this service (per-Account daily OPRF sliding-window quota). */
@Injectable()
export class ContactsValkey implements OnApplicationShutdown {
  readonly client: Valkey;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createValkey(config.valkeyUrl);
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
