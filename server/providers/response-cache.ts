import { createProviderCacheKey, MemoryProviderCache } from './cache.ts';
import type { ProviderResponse } from './contracts.ts';
import { isProviderResponse } from './contracts.ts';

export interface ProviderResponseCacheOptions<T> {
  cache?: Pick<MemoryProviderCache<ProviderResponse<T>>, 'get' | 'set'>;
  ttlMs?: number;
  now?: () => number;
}

/** Adds bounded TTL caching and in-flight request de-duplication to one provider's responses. */
export class ProviderResponseCache<T> {
  private readonly cache: Pick<MemoryProviderCache<ProviderResponse<T>>, 'get' | 'set'>;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly pending = new Map<string, Promise<ProviderResponse<T>>>();

  constructor(options: ProviderResponseCacheOptions<T> = {}) {
    this.ttlMs = options.ttlMs ?? 5 * 60 * 1000;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs <= 0) throw new RangeError('Provider response cache TTL must be a positive finite number.');
    this.now = options.now ?? Date.now;
    this.cache = options.cache ?? new MemoryProviderCache({ now: this.now });
  }

  async getOrLoad(
    provider: string,
    operation: string,
    input: unknown,
    load: () => Promise<ProviderResponse<T>>,
  ): Promise<ProviderResponse<T>> {
    // JSON round-tripping drops optional undefined properties before canonical key generation.
    const normalizedInput = JSON.parse(JSON.stringify(input)) as unknown;
    const key = createProviderCacheKey(provider, operation, normalizedInput);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    const existing = this.pending.get(key);
    if (existing) return structuredClone(await existing);

    const pending = load().then(response => {
      if (!isProviderResponse(response)) throw new TypeError('Provider returned an invalid response envelope.');
      const expiresAtMs = this.now() + this.ttlMs;
      if (!Number.isFinite(expiresAtMs)) throw new RangeError('Provider response cache expiry is outside the supported time range.');
      const value: ProviderResponse<T> = {
        ...response,
        metadata: { ...response.metadata, expiresAt: new Date(expiresAtMs).toISOString() },
      };
      this.cache.set(key, value, this.ttlMs);
      return value;
    }).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, pending);
    return structuredClone(await pending);
  }
}

/** Returns a non-secret cache namespace for a configured provider endpoint. Sign-in details are left out: they don't change what it answers. */
export function createProviderEndpointScope(endpoint: URL): string {
  return createProviderCacheKey('provider-endpoint', 'scope', {
    origin: endpoint.origin,
    pathname: endpoint.pathname,
    search: endpoint.search,
  });
}
