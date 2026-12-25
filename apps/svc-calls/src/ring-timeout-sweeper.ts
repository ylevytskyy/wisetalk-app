import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { CallsService } from './calls.service';

export interface RingTimeoutSweeperDeps {
  calls: CallsService;
  /** Sweep interval in ms; 0 disables background sweeping (tests call `sweepOnce` directly). */
  intervalMs: number;
  now?: () => number;
}

/** Periodically sweeps unanswered `RINGING` calls past `expires_at` and marks them `missed`. */
export class RingTimeoutSweeper implements OnModuleInit, OnApplicationShutdown {
  private readonly calls: CallsService;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(deps: RingTimeoutSweeperDeps) {
    this.calls = deps.calls;
    this.intervalMs = deps.intervalMs;
    this.now = deps.now ?? Date.now;
  }

  onModuleInit(): void {
    if (this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.sweepOnce().catch(() => {
        // Never crash the background sweeper timer.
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

  async sweepOnce(at?: Date): Promise<number> {
    const nowDate = at ?? new Date(this.now());
    const [expiredRinging, expiredGroup] = await Promise.all([
      this.calls.sweepExpiredRingingCalls(nowDate),
      this.calls.sweepAbandonedGroupParticipants(nowDate),
    ]);
    return expiredRinging + expiredGroup;
  }
}
