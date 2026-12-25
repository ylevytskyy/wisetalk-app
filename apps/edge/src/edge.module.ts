import { Inject, Injectable, Module, Optional, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { createValkey, type Valkey } from '@wisetalk/server-kernel';
import { EchoClient, EDGE_CONFIG, type EdgeConfig } from './echo.client';
import { EchoController } from './echo.controller';
import { HealthController } from './health.controller';
import { AuthController } from './auth/auth.controller';
import { EDGE_VALKEY } from './auth/auth.guard';
import { DevOtpSinkController } from './auth/dev-sink.controller';
import { LockController } from './auth/lock.controller';
import { NoticesController } from './auth/notices.controller';
import { CallsClient } from './calls/calls.client';
import { CallsController } from './calls/calls.controller';
import { ConversationCallsController } from './calls/conversation-calls.controller';
import { ContactsClient } from './contacts/contacts.client';
import { ContactsController } from './contacts/contacts.controller';
import { DevicesController } from './devices/devices.controller';
import { GroupsClient } from './groups/groups.client';
import { GroupsController } from './groups/groups.controller';
import { IdentityClient } from './identity/identity.client';
import { KeysClient } from './keys/keys.client';
import { KeysController } from './keys/keys.controller';
import { MediaClient } from './media/media.client';
import { MediaController } from './media/media.controller';
import { TransfersController } from './media/transfers.controller';
import { MessagingClient } from './messaging/messaging.client';
import { MessagingController } from './messaging/messaging.controller';
import { NotificationsClient } from './notifications/notifications.client';
import { PushTokensController } from './notifications/push-tokens.controller';
import { PrivacyController } from './privacy/privacy.controller';

@Injectable()
class EdgeValkeyLifecycle implements OnApplicationShutdown {
  constructor(@Optional() @Inject(EDGE_VALKEY) private readonly valkey?: Valkey) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.valkey !== undefined) await this.valkey.quit().catch(() => undefined);
  }
}

@Module({})
export class EdgeModule {
  static register(config: EdgeConfig): DynamicModule {
    const isProduction = config.isProduction ?? process.env['NODE_ENV'] === 'production';
    return {
      module: EdgeModule,
      controllers: [
        HealthController,
        ...(isProduction ? [] : [EchoController]),
        AuthController,
        DevicesController,
        LockController,
        NoticesController,
        KeysController,
        ContactsController,
        MessagingController,
        MediaController,
        TransfersController,
        PushTokensController,
        CallsController,
        ConversationCallsController,
        GroupsController,
        PrivacyController,
        ...(config.devOtpSink === true ? [DevOtpSinkController] : []),
      ],
      providers: [
        { provide: EDGE_CONFIG, useValue: config },
        ...(config.valkeyUrl !== undefined
          ? [{ provide: EDGE_VALKEY, useFactory: () => createValkey(config.valkeyUrl!) }]
          : []),
        EdgeValkeyLifecycle,
        EchoClient,
        IdentityClient,
        KeysClient,
        ContactsClient,
        MessagingClient,
        MediaClient,
        NotificationsClient,
        CallsClient,
        GroupsClient,
      ],
    };
  }
}
