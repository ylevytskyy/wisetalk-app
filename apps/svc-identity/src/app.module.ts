import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { GRPC_SERVER_OPTIONS, GrpcServerHost } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createKafkaPublisher, OutboxRelay, type KafkaPublisher } from '@wisetalk/server-kafka';
import { APP_CONFIG, IdentityDatabase, type AppConfig } from './identity.database';
import { IdentityMessaging, KAFKA_PUBLISHER } from './identity.messaging';
import { AccountsService } from './accounts/accounts.service';
import { ContactsIndexerClient, type ContactsIndexer } from './accounts/contacts.client';
import { IdentityGrpc } from './identity.grpc';
import { LinkingService } from './linking/linking.service';
import { LockService } from './lock/lock.service';
import { PinRateLimiter } from './lock/pin-rate-limit';
import { NoticesService } from './notices/notices.service';
import { IdentityValkey } from './identity.valkey';
import { DEV_OTP_SINK, DevOtpSink } from './otp/dev-sink';
import { DevOtpProvider } from './otp/dev.provider';
import { OtpService } from './otp/otp.service';
import { OtpRateLimiter } from './otp/rate-limit';
import { VerifyRateLimiter } from './otp/verify-rate-limit';
import type { OtpProvider } from './otp/otp.provider';
import { SessionService } from './session/session.service';
import { TokenEndpointRateLimiter } from './session/token-rate-limit';
import { SCHEMA } from './schema';
import { SERVICE_NAME } from './telemetry';

const OTP_PROVIDER = Symbol('OTP_PROVIDER');
const CONTACTS_INDEXER = Symbol('CONTACTS_INDEXER');

/** gRPC server (with the standard health service), service database, outbox relay. Register your gRPC services on `GrpcServerHost` from a provider's `onModuleInit`. */
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    const { kafka } = config;
    const messaging: Provider[] =
      kafka === undefined
        ? []
        : [
            {
              provide: KAFKA_PUBLISHER,
              useFactory: () => createKafkaPublisher({ brokers: kafka.brokers, clientId: 'svc-identity' }),
            },
            {
              provide: OutboxRelay,
              useFactory: (d: IdentityDatabase, publisher: KafkaPublisher) => new OutboxRelay({ pool: d.pool, schema: SCHEMA, publisher }),
              inject: [IdentityDatabase, KAFKA_PUBLISHER],
            },
            IdentityMessaging,
          ];
    if (config.otpProvider === undefined && !config.devOtpSink) {
      throw new Error('No OTP provider configured: set DEV_OTP_SINK=1 (test environments) or supply a provider');
    }
    return {
      module: AppModule,
      providers: [
        { provide: DEV_OTP_SINK, useValue: config.devOtpSink ? new DevOtpSink() : undefined },
        {
          provide: OTP_PROVIDER,
          useFactory: (sink: DevOtpSink | undefined): OtpProvider => config.otpProvider ?? new DevOtpProvider(sink!),
          inject: [DEV_OTP_SINK],
        },
        IdentityValkey,
        {
          provide: OtpService,
          useFactory: (d: IdentityDatabase, v: IdentityValkey, provider: OtpProvider) =>
            new OtpService({ provider, db: d.db, limiter: new OtpRateLimiter(v.client), hmacKey: config.otpHmacKey }),
          inject: [IdentityDatabase, IdentityValkey, OTP_PROVIDER],
        },
        {
          provide: SessionService,
          useFactory: (d: IdentityDatabase, v: IdentityValkey) =>
            new SessionService({ db: d.db, signAccess: createAccessTokenSigner(config.session), valkey: v.client }),
          inject: [IdentityDatabase, IdentityValkey],
        },
        {
          provide: LinkingService,
          useFactory: (d: IdentityDatabase, v: IdentityValkey, sessions: SessionService) =>
            new LinkingService({ db: d.db, valkey: v.client, sessions }),
          inject: [IdentityDatabase, IdentityValkey, SessionService],
        },
        {
          provide: LockService,
          useFactory: (d: IdentityDatabase, v: IdentityValkey) =>
            new LockService({ db: d.db, hmacKey: config.otpHmacKey, argon: config.pinArgon2, limiter: new PinRateLimiter(v.client) }),
          inject: [IdentityDatabase, IdentityValkey],
        },
        {
          provide: TokenEndpointRateLimiter,
          useFactory: (v: IdentityValkey) => new TokenEndpointRateLimiter(v.client, config.otpHmacKey),
          inject: [IdentityValkey],
        },
        {
          provide: NoticesService,
          useFactory: (d: IdentityDatabase) => new NoticesService({ db: d.db }),
          inject: [IdentityDatabase],
        },
        {
          provide: CONTACTS_INDEXER,
          useFactory: (): ContactsIndexer | undefined => {
            if (config.contactsIndexer !== undefined) return config.contactsIndexer;
            if (config.contactsGrpcAddress !== undefined) return new ContactsIndexerClient(config.contactsGrpcAddress);
            return undefined;
          },
        },
        {
          provide: AccountsService,
          useFactory: (
            d: IdentityDatabase,
            otp: OtpService,
            sessions: SessionService,
            locks: LockService,
            v: IdentityValkey,
            contactsIndexer: ContactsIndexer | undefined,
          ) => new AccountsService({ db: d.db, otp, sessions, locks, verifyLimiter: new VerifyRateLimiter(v.client), contactsIndexer }),
          inject: [IdentityDatabase, OtpService, SessionService, LockService, IdentityValkey, CONTACTS_INDEXER],
        },
        { provide: APP_CONFIG, useValue: config },
        { provide: GRPC_SERVER_OPTIONS, useValue: { address: config.grpcAddress, internalAuthAudience: SERVICE_NAME } },
        IdentityDatabase,
        GrpcServerHost,
        IdentityGrpc,
        ...messaging,
      ],
    };
  }
}
