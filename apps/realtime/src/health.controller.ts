import { Controller, Get, Inject, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { Valkey } from '@wisetalk/server-kernel';
import { REALTIME_VALKEY } from './realtime.config';

@Controller()
export class HealthController {
  constructor(@Optional() @Inject(REALTIME_VALKEY) private readonly valkey?: Valkey) {}

  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{ status: 'ready' }> {
    if (this.valkey !== undefined) {
      try {
        const pong = await this.valkey.ping();
        if (pong !== 'PONG') throw new Error('unexpected valkey ping');
      } catch {
        throw new ServiceUnavailableException({ statusCode: 503, status: 'not_ready' });
      }
    }
    return { status: 'ready' };
  }
}
