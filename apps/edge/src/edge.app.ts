import type { INestApplication, LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { httpTraceMiddleware } from '@wisetalk/server-observability';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Valkey } from '@wisetalk/server-kernel';
import { EDGE_VALKEY } from './auth/auth.guard';
import { corsMiddleware } from './cors';
import type { EdgeConfig } from './echo.client';
import { EdgeModule } from './edge.module';
import { EdgeRateLimiter, edgeRateLimitMiddleware } from './rate-limit';
import { securityHeadersMiddleware } from './security-headers';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
/** JSON body cap of every route but KeyPackage publish and Group commits. */
const BODY_LIMIT_BYTES = 16 * 1024;
/** The publish carries up to 101 KeyPackages (a pool of 100 plus the last-resort one, about 300 bytes each, base64): 128 KiB. */
const KEYS_BODY_LIMIT_BYTES = 128 * 1024;
/** Group commits carry base64 Commit + GroupInfo (up to 512 KiB raw each) + Welcomes (ADR 0013): 2 MiB. */
const GROUPS_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

function routeBodyLimit(path: string): number {
  if (path.startsWith('/v1/groups')) return GROUPS_BODY_LIMIT_BYTES;
  if (path === '/v1/keys' || path.startsWith('/v1/conversations') || path.startsWith('/v1/contacts')) {
    return KEYS_BODY_LIMIT_BYTES;
  }
  return BODY_LIMIT_BYTES;
}

/** Enforces required security config when running in production so revocation and internal auth never fail open. */
export function assertEdgeProductionConfig(env: NodeJS.ProcessEnv): void {
  if (env['NODE_ENV'] !== 'production') return;
  if (!env['VALKEY_URL']) {
    throw new Error('VALKEY_URL must be set in production so device revocation checks cannot fail open');
  }
  if (!env['INTERNAL_AUTH_PUBLIC_KEYS']) {
    throw new Error('INTERNAL_AUTH_PUBLIC_KEYS must be set in production');
  }
}

/** Builds the edge HTTP app (shared by main and tests). */
export async function createEdge(config: EdgeConfig, options: { logger?: false | LoggerService } = {}): Promise<INestApplication> {
  const isProduction = config.isProduction ?? process.env['NODE_ENV'] === 'production';
  const app = await NestFactory.create<NestExpressApplication>(EdgeModule.register({ ...config, isProduction }), { ...options, bodyParser: false });
  app.disable('x-powered-by');
  // Explicit hop count: req.ip is the socket address (0) or the client the trusted proxies saw; never the raw header.
  app.set('trust proxy', config.trustProxyHops ?? 0);
  // First, so every answer (also 4xx) carries a traceparent and the whole chain runs inside the request span.
  app.use(httpTraceMiddleware());
  app.use(securityHeadersMiddleware({ isProduction }));
  // Development only (EDGE_CORS_ORIGINS): the Expo web dev server is another origin. Nothing is added unless an origin is listed.
  if ((config.corsOrigins?.length ?? 0) > 0) app.use(corsMiddleware(config.corsOrigins!));
  const valkey = config.valkeyUrl !== undefined ? app.get<Valkey>(EDGE_VALKEY, { strict: false }) : undefined;
  const rateLimiter = new EdgeRateLimiter(valkey);
  app.use(
    edgeRateLimitMiddleware(rateLimiter, {
      enabled: config.rateLimitEnabled ?? true,
      ...config.rateLimitOverrides,
    }),
  );
  // Only application/json is accepted; anything else with a body gets 415 (curl callers must send the header).
  app.use((req: { method: string; is(type: string): string | false | null }, res: { status(code: number): { json(body: unknown): void } }, next: () => void) => {
    if (BODY_METHODS.has(req.method) && !req.is('application/json')) {
      res.status(415).json({ statusCode: 415, message: 'content-type must be application/json' });
      return;
    }
    next();
  });
  // Fast-fail declared Content-Length over the route cap before reading any bytes.
  app.use((req: { method: string; path: string; headers: Record<string, string | string[] | undefined> }, res: { status(code: number): { json(body: unknown): void } }, next: () => void) => {
    const limit = routeBodyLimit(req.path);
    if ((BODY_METHODS.has(req.method) || req.method === 'DELETE') && Number(req.headers['content-length'] ?? 0) > limit) {
      res.status(413).json({ statusCode: 413, message: 'payload too large' });
      return;
    }
    next();
  });
  // Enforce the same per-route byte cap on actual buffered bytes so Transfer-Encoding: chunked cannot bypass it.
  app.useBodyParser('json', {
    limit: GROUPS_BODY_LIMIT_BYTES,
    verify: (req: { url?: string }, _res: unknown, buf: Buffer) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (buf.length > routeBodyLimit(path)) {
        throw Object.assign(new Error('payload too large'), { status: 413, statusCode: 413 });
      }
    },
  });
  app.enableShutdownHooks();
  return app;
}
