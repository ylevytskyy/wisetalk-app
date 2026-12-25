import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplication, INestApplicationContext, Type } from '@nestjs/common';

/** Starts an HTTP Nest app with shutdown hooks (SIGTERM drains cleanly). */
export async function bootstrapHttp(module: Type<unknown>, port: number, host = '0.0.0.0'): Promise<INestApplication> {
  const app = await NestFactory.create(module);
  app.enableShutdownHooks();
  await app.listen(port, host);
  return app;
}

/** Starts a Nest app without an HTTP listener (gRPC-only services). */
export async function bootstrapContext(module: Type<unknown>): Promise<INestApplicationContext> {
  const app = await NestFactory.createApplicationContext(module);
  app.enableShutdownHooks();
  return app;
}
