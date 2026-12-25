import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import type { ApnsProviderConfig } from './providers/apns.provider';
import type { FcmProviderConfig } from './providers/fcm.provider';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export type PushProviderConfig =
  | { mode: 'capture' }
  | { mode: 'live'; apns?: ApnsProviderConfig; fcm?: FcmProviderConfig };

export interface AppConfig {
  /** Connection string for the svc_notifications role (never an admin role). */
  databaseUrl: string;
  grpcAddress: string;
  migrationsFolder: string;
  /** Push delivery provider configuration (`capture` for CI/Compose, `live` for APNs/FCM). */
  push: PushProviderConfig;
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
export class NotificationsDatabase implements OnModuleInit, OnApplicationShutdown {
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
