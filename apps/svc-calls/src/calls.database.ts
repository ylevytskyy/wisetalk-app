import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import type { LiveKitConfig } from './livekit.service';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Connection string for the svc_calls role (never an admin role). */
  databaseUrl: string;
  valkeyUrl: string;
  grpcAddress: string;
  messagingGrpcAddress: string;
  notificationsGrpcAddress: string;
  livekit: LiveKitConfig;
  migrationsFolder: string;
  /** Ring timeout window in ms (default 45_000). */
  ringTimeoutMs?: number;
  /** Background ring-timeout sweep interval in ms (default 2_000; 0 disables background timer). */
  sweepIntervalMs?: number;
  /** Active call busy lock TTL in ms (default 120_000). */
  activeLockTtlMs?: number;
  /** Upstream gRPC call deadline in ms (default 3_000; 12_000 for pushes). */
  upstreamDeadlineMs?: number;
  /** Event bus wiring; omit to run without the relay and the projector. */
  kafka?: KafkaConfig;
}

export interface KafkaConfig {
  brokers: string[];
  /** Consumer group of this service's Kafka consumers. */
  groupId: string;
  /** Relay sweep interval; 0 = no background sweeps (tests call sweepOnce themselves). */
  relayIntervalMs: number;
}

/** Owns the pool for the service role; applies this service's migrations on start. */
@Injectable()
export class CallsDatabase implements OnModuleInit, OnApplicationShutdown {
  private readonly service: ServiceDb;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.service = createServiceDb(config.databaseUrl);
  }

  get pool(): Pool {
    return this.service.pool;
  }

  get db(): NodePgDatabase {
    return this.service.db;
  }

  async onModuleInit(): Promise<void> {
    await runMigrations(this.service.pool, { migrationsFolder: this.config.migrationsFolder, schema: SCHEMA });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.service.pool.end();
  }
}
