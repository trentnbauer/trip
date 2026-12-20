# Provider integration

Trip planning uses provider contracts for geocoding, places, routing and AI suggestions. The contracts live in `server/providers/contracts.ts`; implementations can be added without coupling the itinerary domain to a specific vendor.

## Response metadata

Provider results use a `ProviderResponse<T>` envelope containing:

- `provider`: the provider identifier.
- `retrievedAt`: when the app retrieved the response.
- `expiresAt`: optional cache expiry.
- `verifiedAt`: optional source verification time.
- `attribution`: optional attribution text required by the provider.

Provider metadata describes retrieval and source provenance. It does not by itself prove that a place is open or that a route is currently accurate.

## Response cache

`MemoryProviderCache<T>` in `server/providers/cache.ts` provides a bounded in-memory cache.

- Each entry receives its own TTL, chosen by the provider adapter according to that provider's terms.
- Expired entries are removed lazily when accessed or when the cache size is read.
- The cache uses least-recently-used eviction when it reaches its configured capacity.
- Values are cloned on write and read so callers cannot mutate the cached value.
- Cache entries are lost when the server process restarts; this is not persistent storage.
- No background timer is created.

Use `createProviderCacheKey(provider, operation, input)` to create a stable opaque key. Object property order does not affect the key, while array order does. Only include JSON request parameters that affect the result. Never include API credentials or user secrets.

Adapters remain responsible for respecting provider-specific cache restrictions, attribution and freshness requirements. Do not cache errors as successful provider responses.

## Provider HTTP requests

`requestProvider()` in `server/providers/request.ts` wraps provider HTTP calls with a per-attempt timeout and bounded retries.

- Retries transient responses such as `408`, `425`, `429` and `5xx`.
- Respects `Retry-After` when supplied, capped by the adapter's configured maximum delay.
- Uses exponential backoff for other retryable failures.
- Retries `GET`, `HEAD` and `OPTIONS` by default. An adapter must explicitly opt in before retrying a non-idempotent method.
- Returns the final HTTP response to the adapter; non-retryable client errors are not retried.
- Propagates caller cancellation and aborts requests that exceed the configured timeout.

Adapters should choose retry and timeout settings appropriate to each provider's rate limits and service terms. Do not retry non-idempotent requests unless the provider supports idempotency.

