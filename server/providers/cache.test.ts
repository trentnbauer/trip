import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProviderCacheKey, MemoryProviderCache } from './cache.ts';

test('stores and returns cloned provider values', () => {
  const cache = new MemoryProviderCache<{ places: string[] }>();
  const original = { places: ['A', 'B'] };
  cache.set('places:nearby', original, 60_000);
  original.places.push('C');
  const result = cache.get('places:nearby');
  assert.deepEqual(result, { places: ['A', 'B'] });
  result?.places.push('D');
  assert.deepEqual(cache.get('places:nearby'), { places: ['A', 'B'] });
});

test('expires entries lazily using the configured clock', () => {
  let now = 1_000;
  const cache = new MemoryProviderCache<string>({ now: () => now });
  cache.set('route:one', 'cached route', 500);
  assert.equal(cache.get('route:one'), 'cached route');
  now = 1_500;
  assert.equal(cache.get('route:one'), undefined);
  assert.equal(cache.size, 0);
});

test('evicts the least recently used entry when capacity is reached', () => {
  let now = 10;
  const cache = new MemoryProviderCache<number>({ maxEntries: 2, now: () => now++ });
  cache.set('a', 1, 10_000);
  cache.set('b', 2, 10_000);
  assert.equal(cache.get('a'), 1); // a becomes most recently used
  cache.set('c', 3, 10_000);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  assert.equal(cache.size, 2);
});

test('replacing an entry refreshes its TTL and LRU position', () => {
  let now = 0;
  const cache = new MemoryProviderCache<string>({ maxEntries: 2, now: () => now });
  cache.set('a', 'old', 100);
  cache.set('b', 'other', 100);
  now = 50;
  cache.set('a', 'new', 200);
  cache.set('c', 'third', 200);
  assert.equal(cache.get('a'), 'new');
  assert.equal(cache.get('b'), undefined);
});

test('supports delete and clear', () => {
  const cache = new MemoryProviderCache<string>();
  cache.set('a', 'one', 1000);
  cache.set('b', 'two', 1000);
  assert.equal(cache.delete('a'), true);
  assert.equal(cache.delete('a'), false);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('validates cache capacity, keys, values, TTL and clock', () => {
  assert.throws(() => new MemoryProviderCache({ maxEntries: 0 }), /positive whole number/i);
  assert.throws(() => new MemoryProviderCache({ maxEntries: 1.5 }), /positive whole number/i);
  const cache = new MemoryProviderCache<unknown>();
  assert.throws(() => cache.set('', 'value', 100), /non-empty strings/i);
  assert.throws(() => cache.set('a', undefined, 100), /cannot be undefined/i);
  assert.throws(() => cache.set('a', 'value', 0), /positive finite number/i);
  assert.throws(() => cache.set('a', 'value', Number.NaN), /positive finite number/i);
  const badClock = new MemoryProviderCache({ now: () => Number.NaN });
  assert.throws(() => badClock.set('a', 'value', 100), /finite timestamp/i);
});

test('creates stable opaque keys independent of object property order', () => {
  const first = createProviderCacheKey('places', 'search', { query: 'lookout', near: { lat: -37.8, lng: 144.9 } });
  const second = createProviderCacheKey('places', 'search', { near: { lng: 144.9, lat: -37.8 }, query: 'lookout' });
  assert.equal(first, second);
  assert.match(first, /^places:search:[a-f0-9]{64}$/);
  assert.notEqual(first, createProviderCacheKey('routing', 'search', { query: 'lookout', near: { lat: -37.8, lng: 144.9 } }));
  assert.notEqual(first, createProviderCacheKey('places', 'search', { query: 'other', near: { lat: -37.8, lng: 144.9 } }));
});

test('cache key generation preserves array order and rejects non-JSON inputs', () => {
  assert.notEqual(
    createProviderCacheKey('places', 'search', { categories: ['cafe', 'lookout'] }),
    createProviderCacheKey('places', 'search', { categories: ['lookout', 'cafe'] }),
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.throws(() => createProviderCacheKey('places', 'search', circular), /circular references/i);
  assert.throws(() => createProviderCacheKey('places', 'search', { date: new Date() }), /plain JSON values/i);
  assert.throws(() => createProviderCacheKey('places', 'search', { value: undefined }), /plain JSON values/i);
  assert.throws(() => createProviderCacheKey('', 'search', {}), /non-empty/i);
});
