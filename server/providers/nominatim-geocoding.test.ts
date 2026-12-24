import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NominatimGeocodingProvider } from './nominatim-geocoding.ts';

const result = { lat: '-37.8136', lon: '144.9631', display_name: 'Melbourne, Victoria, Australia', osm_type: 'relation', osm_id: '123' };
test('searches Nominatim and maps results with OSM identifiers and attribution', async () => {
  let requested: URL | undefined;
  let headers: Headers | undefined;
  const provider = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example/nominatim', userAgent: 'TripPlanner/1.0 (operator@example.invalid)',
    now: () => 1_800_000_000_000, cacheNow: () => 1_800_000_000_000, request: { maxRetries: 0, fetchImpl: async (input, init) => {
      requested = new URL(String(input)); headers = new Headers(init?.headers);
      return new Response(JSON.stringify([result]), { status: 200 });
    } },
  });
  const response = await provider.search({ query: ' Melbourne ', limit: 3 });
  assert.equal(requested?.pathname, '/nominatim/search');
  assert.equal(requested?.searchParams.get('q'), 'Melbourne');
  assert.equal(requested?.searchParams.get('format'), 'jsonv2');
  assert.equal(requested?.searchParams.get('limit'), '3');
  assert.equal(requested?.searchParams.get('extratags'), '1');
  assert.equal(headers?.get('user-agent'), 'TripPlanner/1.0 (operator@example.invalid)');
  assert.deepEqual(response.data, [{ label: result.display_name, latitude: -37.8136, longitude: 144.9631, providerPlaceId: 'relation:123' }]);
  assert.deepEqual(response.metadata, {
    provider: 'nominatim',
    retrievedAt: new Date(1_800_000_000_000).toISOString(),
    expiresAt: new Date(1_800_086_400_000).toISOString(),
    attribution: 'Data © OpenStreetMap contributors, ODbL',
  });
});

test('gives the opening hours OpenStreetMap has for a place found by name', async () => {
  const provider = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify([
      { ...result, extratags: { opening_hours: 'Mo-Fr 09:00-17:00', website: 'https://example.test' } }, { ...result, extratags: null }, { ...result, extratags: { opening_hours: 7 } },
    ])) },
  });
  assert.deepEqual((await provider.search({ query: 'museum' })).data.map(place => place.openingHours), [['Mo-Fr 09:00-17:00'], undefined, undefined]);
});

test('names the locality at a position, and nothing where there is none', async () => {
  let requested: URL | undefined;
  const provider = new NominatimGeocodingProvider({ baseUrl: 'https://geo.example/', userAgent: 'TripPlanner/1.0', sleep: async () => {}, request: { maxRetries: 0, fetchImpl: async input => {
    requested = new URL(String(input));
    return new Response(JSON.stringify(requested.searchParams.get('lat') === '0' ? { error: 'Unable to geocode' } : result));
  } } });
  assert.equal((await provider.reverse({ latitude: -37.8, longitude: 144.9 })).data[0].label, result.display_name);
  assert.deepEqual([requested?.pathname, requested?.searchParams.get('zoom')], ['/reverse', '13']);
  assert.deepEqual((await provider.reverse({ latitude: 0, longitude: 0 })).data, []);
});

test('filters malformed result rows and supports place_id fallback', async () => {
  const provider = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify([
      { lat: '91', lon: '10', display_name: 'Outside earth' },
      { lat: '1', lon: '2', display_name: 'Fallback', place_id: 99 },
      { lat: 'bad', lon: '2', display_name: 'Bad coordinates' },
    ])) },
  });
  const response = await provider.search({ query: 'test' });
  assert.deepEqual(response.data, [{ label: 'Fallback', latitude: 1, longitude: 2, providerPlaceId: 'place:99' }]);
});

test('serializes requests with at least one second between starts', async () => {
  let now = 0;
  const delays: number[] = [];
  let calls = 0;
  const provider = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    now: () => now,
    sleep: async delay => { delays.push(delay); now += delay; },
    request: { maxRetries: 0, fetchImpl: async () => { calls++; return new Response('[]'); } },
  });
  await Promise.all([provider.search({ query: 'one' }), provider.search({ query: 'two' }), provider.search({ query: 'three' })]);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 1000]);
});

test('validates inputs and does not silently ignore proximity bias', async () => {
  const provider = new NominatimGeocodingProvider({ baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0' });
  await assert.rejects(provider.search({ query: ' ' }), /query is required/i);
  await assert.rejects(provider.search({ query: 'x'.repeat(201) }), /200 characters/i);
  await assert.rejects(provider.search({ query: 'test', limit: 11 }), /between 1 and 10/i);
  await assert.rejects(provider.search({ query: 'test', near: { latitude: 0, longitude: 0 } }), /proximity bias is not implemented/i);
  assert.throws(() => new NominatimGeocodingProvider({ baseUrl: 'https://geo.example', userAgent: '' }), /User-Agent is required/i);
  assert.throws(() => new NominatimGeocodingProvider({ baseUrl: 'file:///tmp/geo', userAgent: 'TripPlanner/1.0' }), /HTTP or HTTPS/i);
});

test('surfaces HTTP and malformed JSON errors', async () => {
  const unavailable = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response('unavailable', { status: 503 }) },
  });
  await assert.rejects(unavailable.search({ query: 'test' }), /HTTP 503/i);
  const malformed = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response('{') },
  });
  await assert.rejects(malformed.search({ query: 'test' }), /invalid JSON/i);
});

test('caches geocoding results and refreshes them after the configured TTL', async () => {
  let clock = 1000;
  let calls = 0;
  const provider = new NominatimGeocodingProvider({
    baseUrl: 'https://geo.example',
    userAgent: 'TripPlanner/1.0',
    now: () => clock,
    cacheNow: () => clock,
    cacheTtlMs: 500,
    sleep: async ms => { clock += ms; },
    request: { maxRetries: 0, fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify([result]));
    } },
  });
  const first = await provider.search({ query: 'Melbourne' });
  const second = await provider.search({ query: 'Melbourne' });
  assert.equal(calls, 1);
  assert.equal(first.metadata.expiresAt, new Date(1500).toISOString());
  assert.deepEqual(second, first);
  clock = 1500;
  await provider.search({ query: 'Melbourne' });
  assert.equal(calls, 2);
});

test('a long address is cut to the length a stop can have', async () => {
  const provider = new NominatimGeocodingProvider({ baseUrl: 'https://geo.example', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify([{ ...result, display_name: 'x'.repeat(400) }])) } });
  assert.equal((await provider.search({ query: 'museum' })).data[0].label.length, 300);
});
