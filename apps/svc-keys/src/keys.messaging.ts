import { Inject, Injectable, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { AccountReregisteredConsumer } from './consumers/account-reregistered';
import { APP_CONFIG, type AppConfig } from './keys.database';

export const KAFKA_PUBLISHER = Symbol('KAFKA_PUBLISHER');

/**
 * Starts and stops the outbox relay and the AccountReregistered consumer with the app.
 */
@Injectable()
export class KeysMessaging implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
    @Inject(KAFKA_PUBLISHER) private readonly publisher: KafkaPublisher,
    @Inject(AccountReregisteredConsumer) private readonly reregistered: AccountReregisteredConsumer,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.reregistered.start();
    const interval = this.config.kafka?.relayIntervalMs ?? 0;
    if (interval > 0) this.relay.start(interval);
  }

  // Before any provider's onApplicationShutdown, so the DB pool is still open while sweeps drain.
  async beforeApplicationShutdown(): Promise<void> {
    await this.relay.stop();
    await this.reregistered.stop();
    await this.publisher.disconnect();
  }
}
