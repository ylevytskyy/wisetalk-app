import { Inject, Injectable, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, type AppConfig } from './echo.database';
import { EchoProjector } from './echo.projector';

export const KAFKA_PUBLISHER = Symbol('KAFKA_PUBLISHER');

/** Starts and stops the relay and the projector with the app. */
@Injectable()
export class EchoMessaging implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
    @Inject(EchoProjector) private readonly projector: EchoProjector,
    @Inject(KAFKA_PUBLISHER) private readonly publisher: KafkaPublisher,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.projector.start();
    const interval = this.config.kafka?.relayIntervalMs ?? 0;
    if (interval > 0) this.relay.start(interval);
  }

  // Before any provider's onApplicationShutdown, so the DB pool is still open while sweeps drain.
  async beforeApplicationShutdown(): Promise<void> {
    await this.relay.stop();
    await this.projector.stop();
    await this.publisher.disconnect();
  }
}
