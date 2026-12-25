import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Connection string for the svc_groups role (never an admin role). */
  databaseUrl: string;
  grpcAddress: string;
  /** host:port of svc-messaging's gRPC server (internal authenticated gRPC). */
  messagingGrpcAddress: string;
  /** host:port of svc-identity's gRPC server (internal authenticated gRPC). */
  identityGrpcAddress: string;
  /** Optional host:port of svc-calls's gRPC server for best-effort mid-call eviction (ADR 0014). */
  callsGrpcAddress?: string;
  /** Per-call upstream gRPC deadline in ms (default 3000). */
  upstreamDeadlineMs?: number;
  migrationsFolder: string;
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
export class GroupsDatabase implements OnModuleInit, OnApplicationShutdown {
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
