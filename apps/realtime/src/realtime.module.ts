import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { DeliverySubscriber } from './delivery/subscriber';
import { HealthController } from './health.controller';
import { RealtimeMessagingClient } from './messaging/messaging.client';
import { InternalPrivacyController } from './presence/internal-privacy.controller';
import { PresenceService } from './presence/presence.service';
import { PrivacyService } from './presence/privacy.service';
import { REALTIME_CONFIG, REALTIME_SUB_VALKEY, REALTIME_VALKEY, type RealtimeConfig } from './realtime.config';
import { RevocationConsumer } from './revocation/revocation.consumer';
import { settleWithin } from './settle-within';
import { WsAuthService } from './ws/auth';
import { RealtimeGateway } from './ws/gateway';

const QUIT_GRACE_MS = 1_000;

@Injectable()
class ValkeyLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(REALTIME_VALKEY) private readonly valkey: Valkey,
    @Inject(REALTIME_SUB_VALKEY) private readonly subValkey: Valkey,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    // While Valkey is away, QUIT waits behind the commands queued for it.
    await settleWithin(Promise.allSettled([this.subValkey.quit(), this.valkey.quit()]), QUIT_GRACE_MS);
    this.subValkey.disconnect();
    this.valkey.disconnect();
  }
}

@Module({})
export class RealtimeModule {
  static register(config: RealtimeConfig): DynamicModule {
    return {
      module: RealtimeModule,
      controllers: [HealthController, InternalPrivacyController],
      providers: [
        { provide: REALTIME_CONFIG, useValue: config },
        { provide: REALTIME_VALKEY, useFactory: () => createValkey(config.valkeyUrl) },
        { provide: REALTIME_SUB_VALKEY, useFactory: () => createValkey(config.valkeyUrl, { autoResubscribe: false }) },
        ValkeyLifecycle,
        RealtimeMessagingClient,
        PrivacyService,
        PresenceService,
        DeliverySubscriber,
        WsAuthService,
        RealtimeGateway,
        ...(config.kafka === undefined ? [] : [RevocationConsumer]),
      ],
    };
  }
}
