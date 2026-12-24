import { isIPv6 } from 'node:net';

/** What to count an address under. One IPv6 connection has a whole /64 of addresses to pick from, so those count as one. */
export function addressKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1).split('::').map(part => part.split(':').filter(Boolean));
  return [...head, ...Array(8 - head.length - (tail?.length ?? 0)).fill('0'), ...(tail ?? [])].slice(0, 4).join(':') + '::/64';
}

/** Per-address (or other key) request limit over a fixed window, one minute unless given. A limit of 0 turns it off; a function is read on each request. */
export function rateLimiter(limitOf: number | (() => number), maxTracked = 10_000, windowMs = 60_000) {
  const hits = new Map<string, { count: number; at: number }>();
  return {
    /** True when this request is over the limit. Loopback (the container's own health checks and tools) is never limited. */
    over(ip: string, now = Date.now()): boolean {
      const limit = typeof limitOf === 'function' ? limitOf() : limitOf;
      if (!(limit > 0) || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return false;
      ip = addressKey(ip);
      let hit = hits.get(ip);
      if (!hit || now - hit.at >= windowMs) {
        if (!hit && hits.size >= maxTracked) hits.delete(hits.keys().next().value!);
        hit = { count: 0, at: now };
        hits.set(ip, hit);
      }
      return ++hit.count > limit;
    },
  };
}
