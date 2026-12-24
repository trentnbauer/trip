/** Per-address (or other key) request limit over a fixed window, one minute unless given. A limit of 0 turns it off; a function is read on each request. */
export function rateLimiter(limitOf: number | (() => number), maxTracked = 10_000, windowMs = 60_000) {
  const hits = new Map<string, { count: number; at: number }>();
  return {
    /** True when this request is over the limit. Loopback (the container's own health checks and tools) is never limited. */
    over(ip: string, now = Date.now()): boolean {
      const limit = typeof limitOf === 'function' ? limitOf() : limitOf;
      if (!(limit > 0) || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return false;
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
