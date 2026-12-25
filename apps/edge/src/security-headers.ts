import type { IncomingMessage, ServerResponse } from 'node:http';

export interface SecurityHeadersOptions {
  /** Enables Strict-Transport-Security when serving behind TLS in production. */
  isProduction?: boolean;
}

/**
 * Sets baseline HTTP security headers on every response (API-only surface: no framing, no MIME sniffing, no scripts).
 */
export function securityHeadersMiddleware(
  options: SecurityHeadersOptions = {},
): (_req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const isProd = options.isProduction ?? process.env['NODE_ENV'] === 'production';
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
    if (isProd) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}
