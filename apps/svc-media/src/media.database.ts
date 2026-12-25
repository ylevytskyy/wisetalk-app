import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import type { MediaS3Config } from './media.s3';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Connection string for the svc_media role (never an admin role). */
  databaseUrl: string;
  grpcAddress: string;
  migrationsFolder: string;
  /** Valkey for per-Account daily upload quota (`redis://[:password@]host:port`). */
  valkeyUrl: string;
  /** S3/SeaweedFS connection config. */
  s3: MediaS3Config;
  /** host:port of svc-messaging's gRPC server for CheckMembership. */
  messagingGrpcAddress: string;
  /** Deadline in ms for CheckMembership RPC (default 3000). */
  messagingDeadlineMs?: number;
  /** Per-Account daily upload quota in bytes (default 1 GiB). */
  dailyQuotaBytes?: number;
  /** TTL cleanup sweep interval in ms; 0 disables background sweeps (default 5 min in main.ts). */
  cleanupIntervalMs?: number;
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
export class MediaDatabase implements OnModuleInit, OnApplicationShutdown {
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
