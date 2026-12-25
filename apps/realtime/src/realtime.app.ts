import type { Server as HttpServer } from 'node:http';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { httpTraceMiddleware } from '@wisetalk/server-observability';
import type { RealtimeConfig } from './realtime.config';
import { RealtimeModule } from './realtime.module';
import { RealtimeGateway } from './ws/gateway';

/** Builds the realtime HTTP + WebSocket app (shared by main and tests). */
export async function createRealtime(config: RealtimeConfig, options: { logger?: false | LoggerService } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(RealtimeModule.register(config), { ...options });
  app.disable('x-powered-by');
  app.use((_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(httpTraceMiddleware());
  app.enableShutdownHooks();

  const gateway = app.get(RealtimeGateway);
  gateway.attach(app.getHttpServer() as HttpServer);

  return app;
}
