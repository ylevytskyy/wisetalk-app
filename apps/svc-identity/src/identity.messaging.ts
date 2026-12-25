import { Inject, Injectable, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, type AppConfig } from './identity.database';

export const KAFKA_PUBLISHER = Symbol('KAFKA_PUBLISHER');

/**
 * Starts and stops the outbox relay with the app. To consume a topic, add a `KafkaConsumerHost`
 * provider (see apps/svc-echo/src/echo.projector.ts), start it in `onApplicationBootstrap` and stop it below.
 */
@Injectable()
export class IdentityMessaging implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
    @Inject(KAFKA_PUBLISHER) private readonly publisher: KafkaPublisher,
  ) {}

  onApplicationBootstrap(): void {
    const interval = this.config.kafka?.relayIntervalMs ?? 0;
    if (interval > 0) this.relay.start(interval);
  }

  // Before any provider's onApplicationShutdown, so the DB pool is still open while sweeps drain.
  async beforeApplicationShutdown(): Promise<void> {
    await this.relay.stop();
    await this.publisher.disconnect();
  }
}
