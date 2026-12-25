type Env = Record<string, string | undefined>;

const MAX_HOPS = 10;

/**
 * Number of reverse proxies in front of edge whose X-Forwarded-For entry is trusted (TRUST_PROXY_HOPS; 0 = none, the
 * socket address is the client). Unset is 0 outside production and a startup error when NODE_ENV=production: a wrong
 * guess either collapses every client into the proxy's address (one shared rate-limit bucket) or lets clients choose
 * their own address with a header.
 */
export function loadTrustProxyHops(env: Env): number {
  const raw = env['TRUST_PROXY_HOPS'];
  if (raw === undefined || raw === '') {
    if (env['NODE_ENV'] === 'production') throw new Error('TRUST_PROXY_HOPS must be set in production (number of trusted reverse proxies, 0 for none)');
    return 0;
  }
  if (!/^\d+$/.test(raw) || Number(raw) > MAX_HOPS) throw new Error(`TRUST_PROXY_HOPS must be an integer 0-${MAX_HOPS}`);
  return Number(raw);
}
