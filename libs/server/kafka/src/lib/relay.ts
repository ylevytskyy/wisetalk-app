import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { quoteIdent } from '@wisetalk/server-kernel';
import { currentTraceparent, inSpan } from '@wisetalk/server-observability';
import { SpanKind } from '@opentelemetry/api';
import type { EventPublisher } from './publisher';

export interface OutboxRelayOptions {
  pool: pg.Pool;
  /** Service schema holding the `outbox` table. */
  schema: string;
  publisher: EventPublisher;
  /** Rows locked and published per sweep. Default 50. */
  batchSize?: number;
}

export interface SweepResult {
  /** Rows acknowledged by the broker and marked published in this sweep. */
  published: number;
  /** True when a publish failed; the rest of the batch stays pending for the next sweep. */
  failed: boolean;
}

interface OutboxRow {
  id: string;
  message_id: string;
  topic: string;
  key: string;
  payload: unknown;
  /** Trace context of the request that wrote the row; null for rows written outside a trace. */
  traceparent: string | null;
}

/**
 * Publishes `<schema>.outbox` rows to Kafka. Rows are claimed with `FOR UPDATE SKIP LOCKED`, so
 * relay instances never publish the same row at once. A row is marked published only after the
 * broker acknowledged it: a crash in between re-sends it, and the consumer's inbox absorbs that.
 */
export class OutboxRelay {
  private readonly log = new Logger('outbox-relay');
  private readonly outbox: string;
  private readonly batchSize: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private inflight: Promise<unknown> | undefined;

  constructor(private readonly options: OutboxRelayOptions) {
    this.outbox = `${quoteIdent('schema', options.schema)}."outbox"`;
    this.batchSize = options.batchSize ?? 50;
  }

  async sweepOnce(): Promise<SweepResult> {
    const client = await this.options.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<OutboxRow>(
        `SELECT id, message_id, topic, key, payload, traceparent FROM ${this.outbox}
         WHERE published_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );
      const done: string[] = [];
      let failed = false;
      for (const row of rows) {
        try {
          // The publish span continues the request's trace (carried in the row), not the relay's own loop.
          await inSpan(
            `${row.topic} publish`,
            { kind: SpanKind.PRODUCER, parentTraceparent: row.traceparent, attributes: { 'messaging.system': 'kafka', 'messaging.destination.name': row.topic } },
            () =>
              this.options.publisher.publish({
                topic: row.topic,
                key: row.key,
                value: JSON.stringify(row.payload),
                messageId: row.message_id,
                traceparent: currentTraceparent(),
              }),
          );
          done.push(row.id);
        } catch (err) {
          // Stop at the first failure to keep per-key order; the row and the rest stay pending.
          // Order holds for a single relay only: concurrent relays (SKIP LOCKED) may interleave a key's rows.
          this.log.warn(`publish failed, will retry: ${err instanceof Error ? err.name : typeof err}`);
          failed = true;
          break;
        }
      }
      if (done.length > 0) {
        await client.query(`UPDATE ${this.outbox} SET published_at = now() WHERE id = ANY($1::bigint[])`, [done]);
      }
      await client.query('COMMIT');
      return { published: done.length, failed };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Sweeps every `intervalMs` until stop(); sweeps never overlap. */
  start(intervalMs: number): void {
    this.stopped = false;
    const tick = async (): Promise<void> => {
      this.inflight = this.sweepOnce().catch((err) => {
        this.log.error(`sweep failed: ${err instanceof Error ? err.name : typeof err}`);
      });
      await this.inflight;
      this.inflight = undefined;
      if (!this.stopped) this.timer = setTimeout(() => void tick(), intervalMs);
    };
    this.timer = setTimeout(() => void tick(), intervalMs);
  }

  /** Stops the interval and waits for a sweep that is already running. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inflight;
  }
}
