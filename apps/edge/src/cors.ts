type Env = Record<string, string | undefined>;

/** scheme://host[:port], nothing else: no path, no wildcard, no `null`. */
const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;

/**
 * Origins allowed to call edge from a browser (EDGE_CORS_ORIGINS, comma-separated, exact). Meant for one case: the Expo web dev
 * server (for example http://localhost:8107) calling edge on another port. Unset means none, and that is the default. Setting
 * it when NODE_ENV=production is a startup error, so a leftover dev value can not open the production API to a page; there is
 * no wildcard, because answers carry credentials (the refresh cookie).
 */
export function loadCorsOrigins(env: Env): string[] {
  const raw = env['EDGE_CORS_ORIGINS']?.trim();
  if (raw === undefined || raw === '') return [];
  if (env['NODE_ENV'] === 'production') throw new Error('EDGE_CORS_ORIGINS must not be set in production (CORS is a development aid)');
  const origins = raw.split(',').map((o) => o.trim());
  const bad = origins.find((o) => !ORIGIN.test(o));
  if (bad !== undefined) throw new Error(`EDGE_CORS_ORIGINS: "${bad}" is not an origin (scheme://host[:port], exact, no wildcard)`);
  return origins;
}

interface Req {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}
interface Res {
  setHeader(name: string, value: string): void;
  status(code: number): { end(): void };
}

const METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
/** What the client library sends (libs/client/api): the bearer token, JSON, the install id and the web marker. */
const HEADERS = 'authorization, content-type, x-client-fingerprint, x-client-type';
const MAX_AGE_SECONDS = '600';

/** Express middleware: lets the listed origins read edge's answers with credentials, and answers their preflights. Others get nothing. */
export function corsMiddleware(allowed: readonly string[]) {
  const list = new Set(allowed);
  return (req: Req, res: Res, next: () => void): void => {
    const origin = req.headers['origin'];
    if (typeof origin !== 'string' || !list.has(origin)) return next();
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    if (req.method !== 'OPTIONS') return next();
    res.setHeader('Access-Control-Allow-Methods', METHODS);
    res.setHeader('Access-Control-Allow-Headers', HEADERS);
    res.setHeader('Access-Control-Max-Age', MAX_AGE_SECONDS);
    res.status(204).end();
  };
}
