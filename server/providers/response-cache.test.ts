import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderResponseCache } from './response-cache.ts';

test('caches successful provider responses and adds an expiry timestamp', async () => {
  let now = 1000;
  let calls = 0;
  const cache = new ProviderResponseCache<{ value: number }>({ ttlMs: 500, now: () => now });
  const load = async () => {
    calls++;
    return { data: { value: 7 }, metadata: { provider: 'example', retrievedAt: new Date(now).toISOString() } };
  };
  const first = await cache.getOrLoad('example', 'search', { query: 'test' }, load);
  const second = await cache.getOrLoad('example', 'search', { query: 'test' }, load);
  assert.equal(calls, 1);
  assert.equal(first.metadata.expiresAt, new Date(1500).toISOString());
  assert.deepEqual(second, first);
  now = 1500;
  const third = await cache.getOrLoad('example', 'search', { query: 'test' }, load);
  assert.equal(calls, 2);
  assert.equal(third.metadata.expiresAt, new Date(2000).toISOString());
});

test('deduplicates concurrent identical requests but keeps different inputs separate', async () => {
  let calls = 0;
  const cache = new ProviderResponseCache<number>({ ttlMs: 1000 });
  const load = async () => {
    calls++;
    await Promise.resolve();
    return { data: calls, metadata: { provider: 'example', retrievedAt: new Date().toISOString() } };
  };
  const [a, b] = await Promise.all([
    cache.getOrLoad('example', 'lookup', { query: 'same' }, load),
    cache.getOrLoad('example', 'lookup', { query: 'same' }, load),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  await cache.getOrLoad('example', 'lookup', { query: 'different' }, load);
  assert.equal(calls, 2);
});

test('does not cache failed loads and validates cache TTL and response envelopes', async () => {
  assert.throws(() => new ProviderResponseCache({ ttlMs: 0 }), /TTL must be a positive/i);
  const cache = new ProviderResponseCache<number>();
  await assert.rejects(cache.getOrLoad('example', 'lookup', {}, async () => { throw new Error('upstream failure'); }), /upstream failure/);
  await assert.rejects(cache.getOrLoad('example', 'lookup', {}, async () => ({ data: 1, metadata: { provider: '', retrievedAt: 'bad' } })), /invalid response envelope/i);
  const good = await cache.getOrLoad('example', 'lookup', {}, async () => ({ data: 2, metadata: { provider: 'example', retrievedAt: new Date().toISOString() } }));
  assert.equal(good.data, 2);
});

test('endpoint cache scopes do not expose credentials or query secrets', async () => {
  const { createProviderEndpointScope } = await import('./response-cache.ts');
  const scope = createProviderEndpointScope(new URL('https://user:password@example.test/api?token=secret'));
  assert.equal(scope.includes('password'), false);
  assert.equal(scope.includes('secret'), false);
  assert.match(scope, /^provider-endpoint:scope:/);
  assert.equal(scope, createProviderEndpointScope(new URL('https://example.test/api?token=secret')), 'the sign-in is not part of the key');
});
