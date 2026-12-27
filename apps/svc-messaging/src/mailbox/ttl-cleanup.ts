import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { Pool } from 'pg';

export interface TtlCleanupDeps {
  pool: Pool;
  /** Sweep interval in milliseconds; 0 disables background sweeping (tests call `purgeExpired` directly). */
  intervalMs?: number;
  /** Max rows deleted per statement so large TTL sweeps do not starve the connection pool. Default 5000. */
  batchSize?: number;
  now?: () => number;
}

export interface PurgeResult {
  mailboxDeleted: number;
  dedupDeleted: number;
  commitsDeleted: number;
}

const DEFAULT_BATCH_SIZE = 5_000;

/** Periodically purges Mailbox, replay-guard and accepted-commit rows whose 30-day TTL has elapsed. */
export class TtlCleanupService implements OnModuleInit, OnApplicationShutdown {
  private readonly pool: Pool;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(deps: TtlCleanupDeps) {
    this.pool = deps.pool;
    this.intervalMs = deps.intervalMs ?? 0;
    this.batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
    this.now = deps.now ?? Date.now;
  }

  onModuleInit(): void {
    if (this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.purgeExpired().catch(() => {
        // Logged at transport/infra level if needed; never crash the sweep timer.
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async deleteInBatches(sql: string, cutoff: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const res = await this.pool.query(sql, [cutoff, this.batchSize]);
      const count = res.rowCount ?? 0;
      total += count;
      if (count < this.batchSize) return total;
    }
  }

  async purgeExpired(at?: Date): Promise<PurgeResult> {
    const cutoff = at ?? new Date(this.now());
    const [mailboxDeleted, dedupDeleted, commitsDeleted] = await Promise.all([
      this.deleteInBatches(
        `DELETE FROM messaging.mailbox
         WHERE seq IN (SELECT seq FROM messaging.mailbox WHERE expires_at <= $1 LIMIT $2)`,
        cutoff,
      ),
      this.deleteInBatches(
        `DELETE FROM messaging.envelope_dedup
         WHERE (device_id, envelope_id) IN (
           SELECT device_id, envelope_id FROM messaging.envelope_dedup WHERE expires_at <= $1 LIMIT $2
         )`,
        cutoff,
      ),
      this.deleteInBatches(
        `DELETE FROM messaging.accepted_commits
         WHERE (conversation_id, sender_device_id, envelope_id) IN (
           SELECT conversation_id, sender_device_id, envelope_id
           FROM messaging.accepted_commits WHERE expires_at <= $1 LIMIT $2
         )`,
        cutoff,
      ),
    ]);
    return { mailboxDeleted, dedupDeleted, commitsDeleted };
  }
}
