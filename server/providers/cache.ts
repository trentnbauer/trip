import { createHash } from 'node:crypto';

export interface ProviderCacheOptions {
  /** Maximum number of live entries. Least-recently-used entries are evicted first. */
  maxEntries?: number;
  /** Injectable clock for deterministic tests. Defaults to Date.now. */
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Small bounded in-memory cache for provider responses.
 * Callers choose each entry's TTL according to the provider's caching terms.
 * Expired entries are removed lazily; no background timer is created.
 */
export class MemoryProviderCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: ProviderCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? 500;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('Provider cache capacity must be a positive whole number.');
    }
    this.maxEntries = maxEntries;
    this.now = options.now ?? Date.now;
  }

  get(key: string): T | undefined {
    this.validateKey(key);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.currentTime() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return structuredClone(entry.value);
  }

  set(key: string, value: T, ttlMs: number): void {
    this.validateKey(key);
    if (value === undefined) throw new TypeError('Provider cache values cannot be undefined.');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new RangeError('Provider cache TTL must be a positive finite number.');
    const expiresAt = this.currentTime() + ttlMs;
    if (!Number.isFinite(expiresAt)) throw new RangeError('Provider cache expiry is outside the supported time range.');
    const cloned = structuredClone(value);
    this.entries.delete(key);
    this.entries.set(key, { value: cloned, expiresAt });
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  delete(key: string): boolean {
    this.validateKey(key);
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    const now = this.currentTime();
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(key);
    }
    return this.entries.size;
  }

  private validateKey(key: string): void {
    if (typeof key !== 'string' || !key.trim()) throw new TypeError('Provider cache keys must be non-empty strings.');
  }

  private currentTime(): number {
    const value = this.now();
    if (!Number.isFinite(value)) throw new TypeError('Provider cache clock must return a finite timestamp.');
    return value;
  }
}

function canonicalJson(value: unknown, ancestors = new WeakSet<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError('Provider cache key input cannot contain circular references.');
    ancestors.add(value);
    const result = value.map(item => canonicalJson(item, ancestors));
    ancestors.delete(value);
    return result;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Provider cache key input must contain only plain JSON values.');
    }
    if (ancestors.has(value)) throw new TypeError('Provider cache key input cannot contain circular references.');
    ancestors.add(value);
    const record = value as Record<string, unknown>;
    const result = Object.fromEntries(Object.keys(record).sort().map(key => [key, canonicalJson(record[key], ancestors)]));
    ancestors.delete(value);
    return result;
  }
  throw new TypeError('Provider cache key input must contain only plain JSON values.');
}

/**
 * Creates a stable, opaque key for provider request parameters.
 * Do not include API credentials or user secrets in the input.
 */
export function createProviderCacheKey(provider: string, operation: string, input: unknown): string {
  if (!provider.trim() || !operation.trim()) throw new TypeError('Provider and operation names must be non-empty.');
  const canonical = JSON.stringify(canonicalJson(input));
  const digest = createHash('sha256').update(canonical).digest('hex');
  return `${provider}:${operation}:${digest}`;
}
