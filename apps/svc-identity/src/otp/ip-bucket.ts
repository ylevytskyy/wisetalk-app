import { isIPv4, isIPv6 } from 'node:net';

/** Parses an IPv6 text address (no zone) into 8 groups of 16 bits; embedded dotted IPv4 is allowed in the last 32 bits. */
function groups(ip: string): number[] {
  let text = ip;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const o = dotted[1]!.split('.').map(Number);
    text = `${text.slice(0, -dotted[1]!.length)}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const [head = '', tail, ...rest] = text.split('::');
  if (rest.length > 0) throw new Error('bad ipv6');
  const h = head === '' ? [] : head.split(':');
  const t = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? [] : Array<string>(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16));
}

/**
 * The rate-limit identity of a client address: IPv4 as is, an IPv4-mapped IPv6 address (::ffff:a.b.c.d) as that IPv4, any
 * other IPv6 address as its /64 (one subscriber can use every address in it). Unparseable input shares one bucket.
 */
export function ipBucket(ip: string): string {
  const addr = ip.split('%')[0]!.trim().toLowerCase();
  if (isIPv4(addr)) return addr;
  if (!isIPv6(addr)) return 'unknown';
  const g = groups(addr);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
  const prefix = g.slice(0, 4).map((x) => x.toString(16));
  // Same shape as the spec's examples: four groups then "::/64".
  return `${prefix.join(':')}::/64`;
}
