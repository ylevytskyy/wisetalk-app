import { Inject, Injectable } from '@nestjs/common';
import { applyOnce, KafkaConsumerHost } from '@wisetalk/server-kafka';
import { APP_CONFIG, EchoDatabase, type AppConfig } from './echo.database';
import { ECHO_CREATED_TOPIC } from './echo.handler';
import { SCHEMA } from './schema';

/**
 * Consumes echo.created.v1 and counts it in echo.echo_stats. Deduplicated through echo.inbox on
 * message_id, so a re-sent event counts once.
 */
@Injectable()
export class EchoProjector {
  private readonly consumer: KafkaConsumerHost;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(EchoDatabase) database: EchoDatabase,
  ) {
    if (config.kafka === undefined) throw new Error('EchoProjector needs the kafka config');
    this.consumer = new KafkaConsumerHost({
      brokers: config.kafka.brokers,
      groupId: config.kafka.groupId,
      topic: ECHO_CREATED_TOPIC,
      handler: async ({ messageId }) => {
        await applyOnce(database.pool, SCHEMA, messageId, async (tx) => {
          await tx.query(
            `INSERT INTO echo.echo_stats (id, created_count) VALUES (1, 1)
             ON CONFLICT (id) DO UPDATE SET created_count = echo_stats.created_count + 1`,
          );
        });
      },
    });
  }

  /** Messages handled so far, duplicates included. */
  get delivered(): number {
    return this.consumer.delivered;
  }

  start(): Promise<void> {
    return this.consumer.start();
  }

  stop(): Promise<void> {
    return this.consumer.stop();
  }
}
