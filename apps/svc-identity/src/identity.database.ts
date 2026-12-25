import { Inject, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createServiceDb, runMigrations, type ServiceDb } from '@wisetalk/server-kernel';
import type { ContactsIndexer } from './accounts/contacts.client';
import type { Argon2Params } from './lock/argon';
import type { OtpProvider } from './otp/otp.provider';
import { SCHEMA } from './schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  /** Connection string for the svc_identity role (never an admin role). */
  databaseUrl: string;
  grpcAddress: string;
  migrationsFolder: string;
  /** Valkey for the request-limit counters (`redis://[:password@]host:port`). */
  valkeyUrl: string;
  /** Secret key for the HMACs of numbers and codes (OTP_HMAC_KEY). */
  otpHmacKey: string;
  /** Key access tokens are signed with (SESSION_SIGNING_KEY, SESSION_KID); not the internal-auth key. */
  session: { kid: string; privateKeyPem: string };
  /** DEV_OTP_SINK=1: the dev provider leaves codes in an in-memory sink that `PeekDevCode` reads. Test environments only. */
  devOtpSink: boolean;
  /** The live provider. Without one the service starts only with `devOtpSink`. */
  otpProvider?: OtpProvider;
  /**
   * Argon2id cost of PIN hashes; omit for the production cost (lock/argon.ts). main.ts fills it from `PIN_ARGON2_*`, which
   * only take effect under NODE_ENV=test.
   */
  pinArgon2?: Argon2Params;
  /** Optional host:port of svc-contacts gRPC server for transient signup OPRF indexing (R3). */
  contactsGrpcAddress?: string;
  /** Optional custom ContactsIndexer override (for tests). */
  contactsIndexer?: ContactsIndexer;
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
export class IdentityDatabase implements OnModuleInit, OnApplicationShutdown {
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
