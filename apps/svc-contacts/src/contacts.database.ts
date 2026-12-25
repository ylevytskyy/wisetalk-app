import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import type { AccountDevicesResolver } from './directory/identity.client';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Connection string for the svc_contacts role (never an admin role). */
  databaseUrl: string;
  grpcAddress: string;
  migrationsFolder: string;
  /** Valkey for per-Account OPRF sliding-window quotas (`redis://[:password@]host:port`). */
  valkeyUrl: string;
  /** 32-byte RFC 9497 OPRF server key seed (`OPRF_SERVER_KEY`). */
  oprfServerKey: Uint8Array;
  /** host:port of svc-identity's gRPC server (for resolving active device IDs on lookup). */
  identityGrpcAddress?: string;
  /** Optional custom resolver override (for isolated tests without running svc-identity). */
  devicesResolver?: AccountDevicesResolver;
  /** Daily OPRF element quota per Account (default 2,000). */
  dailyQuotaLimit?: number;
  /** Quota window in milliseconds (default 24 hours). */
  quotaWindowMs?: number;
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
export class ContactsDatabase implements OnModuleInit, OnApplicationShutdown {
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
