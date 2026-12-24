import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseStopDetails } from '../trips/stop-validation.ts';
import type { ValidationIssue } from '../trips/validation.ts';
import { logProviderFailure } from './api.ts';
import { createProvidersFromEnv } from './config.ts';
import { openSavedChecks } from './saved-checks.ts';
import { OverpassPlacesProvider } from './overpass-places.ts';

test('queries nearby OSM elements and maps them into canonical places', async () => {
  let body = '';
  let headers: Headers | undefined;
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0', now: () => 1_800_000_000_000,
    cacheNow: () => 1_800_000_000_000,
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      body = String(init?.body ?? ''); headers = new Headers(init?.headers);
      return new Response(JSON.stringify({ elements: [
        { type: 'node', id: 12, lat: -37.8, lon: 144.9, tags: { name: 'Lookout', tourism: 'viewpoint', website: 'https://example.test', opening_hours: 'Mo-Su 09:00-17:00' } },
        { type: 'way', id: 13, center: { lat: -37.81, lon: 144.91 }, tags: { name: 'Cafe', amenity: 'cafe', 'addr:street': 'Main Road', 'addr:city': 'Example' } },
        { type: 'node', id: 14, lat: 0, lon: 0, tags: { name: 'Unmapped' } },
      ] }));
    } },
  });
  const result = await provider.search({ query: 'viewpoint', near: { latitude: -37.8, longitude: 144.9 }, radiusMetres: 3000, categories: ['scenic_lookout', 'cafe'], limit: 5 });
  const query = new URLSearchParams(body).get('data') || '';
  assert.match(query, /around:3000,-37.8,144.9/);
  assert.match(query, /viewpoint.*out center tags 3;.*cafe.*out center tags 2;/, 'cafés never crowd out the sights');
  assert.match(query, /"name"~"viewpoint",i/);
  assert.equal(headers?.get('user-agent'), 'TripPlanner/1.0');
  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].category, 'scenic_lookout');
  assert.equal(result.data[0].location.providerPlaceId, 'node:12');
  assert.equal(result.data[1].address, 'Main Road, Example');
  assert.deepEqual(result.metadata, { provider: 'overpass', retrievedAt: new Date(1_800_000_000_000).toISOString(), expiresAt: new Date(1_800_000_900_000).toISOString(), attribution: '© OpenStreetMap contributors, ODbL' });
});
test('searches by category without a name filter', async () => {
  let query = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => { query = new URLSearchParams(String(init?.body)).get('data') || ''; return new Response(JSON.stringify({ elements: [] })); } },
  });
  await provider.search({ query: '', near: { latitude: 0, longitude: 0 }, categories: ['fuel'] });
  assert.match(query, /"amenity"="fuel"/);
  assert.doesNotMatch(query, /"name"~/);
});

test('photography interest searches photo-relevant places and classifies suitable subjects', async () => {
  let query = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [
        { type: 'node', id: 101, lat: -37.8, lon: 144.9, tags: { name: 'Waterfall', natural: 'waterfall' } },
        { type: 'node', id: 102, lat: -37.81, lon: 144.91, tags: { name: 'Public artwork', tourism: 'artwork' } },
        { type: 'node', id: 103, lat: -37.82, lon: 144.92, tags: { name: 'Lookout', tourism: 'viewpoint' } },
      ] }));
    } },
  });
  const result = await provider.search({
    query: '', near: { latitude: -37.8, longitude: 144.9 }, interests: ['photography'], limit: 10,
  });
  assert.match(query, /"tourism"="artwork"/);
  assert.match(query, /"natural"="waterfall"/);
  assert.match(query, /"man_made"="lighthouse"/);
  assert.deepEqual(result.data.map(place => place.category), ['photography', 'photography', 'scenic_lookout']);
});

test('photography category search classifies historic and gallery places as photography stops', async () => {
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify({ elements: [
      { type: 'node', id: 104, lat: 1, lon: 2, tags: { name: 'Historic building', historic: 'building' } },
      { type: 'node', id: 105, lat: 1, lon: 2, tags: { name: 'Art gallery', tourism: 'gallery' } },
    ] })) },
  });
  const result = await provider.search({
    query: '', near: { latitude: 1, longitude: 2 }, categories: ['photography'], limit: 5,
  });
  assert.deepEqual(result.data.map(place => place.category), ['photography', 'photography']);
});

test('serializes concurrent requests with a one-second minimum interval', async () => {
  let now = 0; const delays: number[] = []; let calls = 0;
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    now: () => now, sleep: async ms => { delays.push(ms); now += ms; },
    request: { maxRetries: 0, fetchImpl: async () => { calls++; return new Response(JSON.stringify({ elements: [] })); } },
  });
  await Promise.all([1, 2, 3].map(index => provider.search({ query: String(index), near: { latitude: 0, longitude: 0 } })));
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 1000]);
});
test('validates location, radius, result limit and endpoint settings', async () => {
  const provider = new OverpassPlacesProvider({ endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0' });
  await assert.rejects(provider.search({ query: '' }), /approximate location is required/i);
  await assert.rejects(provider.search({ query: '', near: { latitude: 91, longitude: 0 } }), /valid latitude and longitude/i);
  await assert.rejects(provider.search({ query: '', near: { latitude: 0, longitude: 0 }, radiusMetres: 20_001 }), /between 100 and 20000/i);
  await assert.rejects(provider.search({ query: '', near: { latitude: 0, longitude: 0 }, limit: 51 }), /between 1 and 50/i);
  assert.throws(() => new OverpassPlacesProvider({ endpoint: 'file:///tmp/overpass', userAgent: 'TripPlanner/1.0' }), /HTTP or HTTPS/i);
  assert.throws(() => new OverpassPlacesProvider({ endpoint: 'https://overpass.example', userAgent: '' }), /User-Agent is required/i);
});
test('surfaces Overpass remarks, HTTP failures and malformed JSON', async () => {
  const timeout = new OverpassPlacesProvider({ endpoint: 'https://overpass.example', userAgent: 'TripPlanner/1.0', request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify({ elements: [], remark: 'runtime error: Query timed out' })) } });
  await assert.rejects(timeout.search({ query: '', near: { latitude: 0, longitude: 0 } }), /Query timed out/i);
  const unavailable = new OverpassPlacesProvider({ endpoint: 'https://overpass.example', userAgent: 'TripPlanner/1.0', sleep: async () => {}, request: { maxRetries: 0, fetchImpl: async () => new Response('unavailable', { status: 503 }) } });
  await assert.rejects(unavailable.search({ query: '', near: { latitude: 0, longitude: 0 } }), /HTTP 503/i);
  const invalid = new OverpassPlacesProvider({ endpoint: 'https://overpass.example', userAgent: 'TripPlanner/1.0', sleep: async () => {}, request: { maxRetries: 0, fetchImpl: async () => new Response('{') } });
  await assert.rejects(invalid.search({ query: '', near: { latitude: 0, longitude: 0 } }), /invalid JSON/i);
});

test('maps restaurant candidates to the requested meal category and escapes name filters', async () => {
  let query = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter',
    userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [
        { type: 'node', id: 77, lat: 1, lon: 2, tags: { name: 'Dinner House', amenity: 'restaurant' } },
      ] }));
    } },
  });
  const result = await provider.search({
    query: 'Dinner");out;',
    near: { latitude: 1, longitude: 2 },
    categories: ['dinner'],
  });
  assert.equal(result.data[0].category, 'dinner');
  assert.equal(query.includes('Dinner");out;'), false);
  await provider.search({ query: 'a.b\\c{2}"', near: { latitude: 1, longitude: 2 }, categories: ['dinner'] });
  assert.ok(query.includes(String.raw`["name"~"a\\.b\\\\c\\{2\\}\"",i]`), query);
});

test('looking for a meal finds cafés, restaurants, pubs and bakeries, and nothing else', async () => {
  let query = '';
  const node = (id: number, tags: Record<string, string>) => ({ type: 'node', id, lat: 1, lon: 2, tags: { name: 'Place ' + id, ...tags } });
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [node(1, { amenity: 'cafe' }), node(2, { shop: 'bakery' }), node(3, { amenity: 'restaurant' }), node(4, { amenity: 'pub', historic: 'yes' })] }));
    } },
  });
  const near = { latitude: 1, longitude: 2 };
  const { data } = await provider.search({ query: '', near, categories: ['cafe', 'dinner'] });
  assert.deepEqual(data.map(p => p.category), ['cafe', 'cafe', 'dinner', 'dinner']);
  assert.deepEqual([...query.matchAll(/\["(?:amenity|shop)"="(\w+)"\]/g)].map(m => m[1]).sort(), ['bakery', 'cafe', 'fast_food', 'pub', 'restaurant']);
  assert.doesNotMatch(query, /tourism|historic|natural/);
  assert.equal((await provider.search({ query: '', near, interests: ['history'] })).data.at(-1)?.category, 'attraction', 'an old pub is still a sight');
});

test('caches places results and refreshes them after the configured TTL', async () => {
  let clock = 1000;
  let calls = 0;
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter',
    userAgent: 'TripPlanner/1.0',
    now: () => clock,
    cacheNow: () => clock,
    cacheTtlMs: 500,
    sleep: async ms => { clock += ms; },
    request: { maxRetries: 0, fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ elements: [
        { type: 'node', id: 5, lat: 1, lon: 2, tags: { name: 'Lookout', tourism: 'viewpoint' } },
      ] }));
    } },
  });
  const search: Parameters<OverpassPlacesProvider['search']>[0] = { query: '', near: { latitude: 1, longitude: 2 }, categories: ['scenic_lookout'] };
  const first = await provider.search(search);
  const second = await provider.search(search);
  assert.equal(calls, 1);
  assert.equal(first.metadata.expiresAt, new Date(1500).toISOString());
  assert.deepEqual(second, first);
  clock = 1500;
  await provider.search(search);
  assert.equal(calls, 2);
});

test('lists unsealed roads in a box as lines, with their surface', async () => {
  let body = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      body = String(init?.body ?? '');
      return new Response(JSON.stringify({ elements: [
        { type: 'way', id: 1, tags: { highway: 'unclassified', surface: 'gravel', name: 'Ridge Road' }, geometry: [{ lat: -37.5, lon: 144.1 }, { lat: -37.51, lon: 144.12 }] },
        { type: 'way', id: 2, tags: { highway: 'track' }, geometry: [{ lat: -37.6, lon: 144.2 }, { lat: -37.61, lon: 144.21 }] },
        { type: 'way', id: 3, tags: { highway: 'track' }, geometry: [{ lat: 'x', lon: 1 }] },
      ] }));
    } },
  });
  const result = await provider.unsealedRoads({ south: -37.7, west: 144.0, north: -37.4, east: 144.3 });
  const query = new URLSearchParams(body).get('data') || '';
  assert.match(query, /surface"~"\^\(unpaved\|gravel/);
  assert.match(query, /\(-37\.7,144,-37\.4,144\.3\)/);
  assert.deepEqual(result.data, [
    { surface: 'gravel', name: 'Ridge Road', points: [[-37.5, 144.1], [-37.51, 144.12]] },
    { surface: 'track', points: [[-37.6, 144.2], [-37.61, 144.21]] },
  ]);
  await provider.unsealedAlong([[[-37.5, 144.1], [-37.6, 144.2]]]);
  assert.match(new URLSearchParams(body).get('data') || '', /\(around:1000,-37\.50000,144\.10000,-37\.60000,144\.20000\)/);
});

test('lists fuel stations along a path, nodes and mapped areas alike', async () => {
  let query = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [{ type: 'node', id: 1, lat: -37.5, lon: 144.1 }, { type: 'way', id: 2, center: { lat: -37.6, lon: 144.2 } }, { type: 'node', id: 3 }] }));
    } },
  });
  const result = await provider.fuelStations([[-37.5, 144.1], [-38.123456, 144.9]]);
  assert.match(query, /nwr\["amenity"="fuel"\]\(around:3000,-37\.50000,144\.10000,-38\.12346,144\.90000\);out center/);
  assert.deepEqual(result.data, [[-37.5, 144.1], [-37.6, 144.2]]);
  await provider.fuelStations([[-37.5, 144.1], [-38, 144.9]], 'charging');
  assert.match(query, /nwr\["amenity"="charging_station"\]\(around:3000,/);
});

test('lists what is beside a road in one query: each place with its kinds, and a name when it has one', async () => {
  let query = '';
  const node = (id: number, tags?: Record<string, unknown>) => ({ type: 'node', id, lat: -37.5, lon: 144.1, tags });
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [
        node(1, { amenity: 'fuel', brand: 'Ampol', toilets: 'yes' }), node(2, { amenity: 'toilets' }), node(3, { amenity: 'charging_station', name: ' ' }),
        { type: 'way', id: 4, center: { lat: -37.6, lon: 144.2 }, tags: { highway: 'rest_area', name: 'x'.repeat(200) } }, node(5, { amenity: 'pub', name: 'The Pub' }),
        node(6), { type: 'way', id: 7, tags: { amenity: 'cafe' } }, node(8, { amenity: 'bank' }),
      ] }));
    } },
  });
  const { data } = await provider.roadside([[-37.5, 144.1], [-38.123456, 144.9]]);
  assert.match(query, /\(around:2000,-37\.50000,144\.10000,-38\.12346,144\.90000\)/);
  assert.deepEqual(data.map(p => [p.kinds.join(), p.name?.length]), [['fuel,toilets', 5], ['toilets', undefined], ['charging', undefined], ['rest', 80], ['food', 7]]);
  assert.deepEqual([data[3].latitude, data[3].longitude], [-37.6, 144.2]);
});

test('lists the roads beside a path with their speed limits, and keeps the ones the map has no limit for', async () => {
  let query = '';
  const way = (id: number, tags?: Record<string, unknown>, geometry: unknown = [{ lat: -37.5, lon: 144.1 }, { lat: -37.6, lon: 144.2 }]) => ({ type: 'way', id, tags, geometry });
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data') || '';
      return new Response(JSON.stringify({ elements: [
        way(1, { highway: 'primary', maxspeed: '80' }), way(2, { highway: 'residential' }), way(3, { highway: 'motorway', maxspeed: '50 mph' }),
        way(4, { highway: 'tertiary', 'maxspeed:forward': '60', 'maxspeed:backward': '80' }), way(5, { highway: 'primary', oneway: '-1', maxspeed: '70' }),
        ...['none', 'AU:urban', '60;80', '0', '999', '<b>'].map((maxspeed, i) => way(10 + i, { highway: 'primary', maxspeed })),
        way(20, { maxspeed: '50' }, [{ lat: -37.5, lon: 144.1 }, null]), way(21, { maxspeed: '50' }, 'x'), null, { type: 'way' },
      ] }));
    } },
  });
  const { data } = await provider.speedLimits([[-37.5, 144.1], [-38.123456, 144.9]]);
  assert.match(query, /\(around:150,-37\.50000,144\.10000,-38\.12346,144\.90000\)/);
  assert.doesNotMatch(query, /\["maxspeed/, 'a road with no limit has to be known too');
  const points = [[-37.5, 144.1], [-37.6, 144.2]];
  assert.deepEqual(data.slice(0, 5), [
    { id: 1, points, limit: 80, back: 80 }, { id: 2, points }, { id: 3, points, oneway: true, limit: 50 * 1.609344 },
    { id: 4, points, limit: 60, back: 80 }, { id: 5, points: [...points].reverse(), oneway: true, limit: 70 },
  ]);
  assert.deepEqual(data.slice(5).map(road => [road.id, road.limit]), [10, 11, 12, 13, 14, 15].map(id => [id, undefined]));
  const asked = query; query = '';
  await provider.speedLimits([[-37.5, 144.1], [-38.123456, 144.9]]);
  assert.deepEqual([asked.length > 0, query], [true, ''], 'the answer is saved');
});

test('runs one query at a time, and takes a query the server gave up on as a failure, not as no results', async () => {
  let running = 0, most = 0, now = 0;
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    now: () => now, sleep: async ms => { now += ms; },
    request: { maxRetries: 0, fetchImpl: async () => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running--;
      return new Response(JSON.stringify({ elements: [], remark: 'runtime error: Query timed out' }));
    } },
  });
  const path: Array<[number, number]> = [[-37, 144], [-38, 145]];
  const results = await Promise.allSettled([1, 2, 3].flatMap(() => [provider.fuelStations(path), provider.unsealedAlong([path])]));
  assert.equal(most, 1);
  assert.ok(results.every(r => r.status === 'rejected' && /Query timed out/.test(String(r.reason))), 'an empty answer would warn of a stretch with no fuel');
});

test('towns with a choice of places to eat are given first, on top of the limit', async () => {
  let query = '';
  const node = (id: number, tags: Record<string, unknown>) => ({ type: 'node', id, lat: -37.3, lon: 144.1, tags });
  const count = (total: string) => ({ type: 'count', id: 0, tags: { nodes: total, ways: '0', relations: '0', total } });
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      query = new URLSearchParams(String(init?.body)).get('data')!;
      return new Response(JSON.stringify({ elements: [
        node(1, { name: 'One Restaurant', amenity: 'restaurant' }),
        node(2, { name: 'Trentham', place: 'village' }), count('4'), node(3, { name: 'Tiny', place: 'village', historic: 'yes' }), count('1'), node(4, { name: 'Daylesford', place: 'town' }), count('23'),
      ] }));
    } },
  });
  const search = { query: '', near: { latitude: -37.3, longitude: 144.1 }, categories: ['lunch' as const], limit: 1 };
  const { data } = await provider.search({ ...search, foodTowns: true });
  assert.deepEqual(data.map(place => [place.name, place.category, place.eateries]), [['Daylesford', 'lunch', 23], ['Trentham', 'lunch', 4], ['One Restaurant', 'lunch', undefined]]);
  assert.match(query, /foreach\.towns->\.town\(/);
  await provider.search(search);
  assert.doesNotMatch(query, /foreach/, 'only asked for when planning meals');
});

test('an interest in architecture does not bring in every named building', async () => {
  let query = '';
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async (_input, init) => { query = new URLSearchParams(String(init?.body)).get('data')!; return new Response(JSON.stringify({ elements: [] })); } },
  });
  const near = { latitude: -36.7, longitude: 144.2 };
  await provider.search({ query: '', near, interests: ['architecture', 'history'] });
  assert.doesNotMatch(query, /\["building"\]/);
  assert.match(query, /"building"="cathedral"/);
  assert.match(query, /\["historic"\]\[!"shop"\]\[!"office"\]/, 'a dealer in an old building is still a dealer');
  await provider.search({ query: 'Motor Museum', near, interests: ['history'] });
  assert.doesNotMatch(query, /!"shop"/, 'a search by name finds anything');
});

/** A provider on a clock that only moves when it waits, with a server that answers with the next status (then 200s), or drops the connection for 0. */
function scripted(statuses: number[], hasFallback = false) {
  const clock = { now: 0 }, asked: string[] = [], sentAt: number[] = [];
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0', hasFallback,
    now: () => clock.now, cacheNow: () => clock.now, sleep: async ms => { clock.now += ms; },
    request: { maxRetries: 0, fetchImpl: async (_input, init) => {
      sentAt.push(clock.now); asked.push(new URLSearchParams(String(init?.body)).get('data') || '');
      const status = statuses.shift() ?? 200;
      if (!status) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ elements: [] }), { status });
    } },
  });
  return { provider, clock, asked, sentAt };
}
const drive = (n: number): Array<[number, number]> => [[-37, 144 + n], [-38, 145 + n]];

test('after a 429 every query waits 30 seconds, then the refused one is sent again', async () => {
  const { provider, sentAt } = scripted([429]);
  await Promise.all([provider.unsealedAlong([drive(1)]), provider.fuelStations(drive(2))]);
  assert.deepEqual(sentAt, [0, 30_000, 31_000]);
});

test('a server that keeps failing is left alone for longer each time, and is asked normally once it answers', async () => {
  const { provider, clock, sentAt } = scripted([429, 0, 0]);
  await assert.rejects(provider.unsealedAlong([drive(1)]), /fetch failed/);
  await assert.rejects(provider.unsealedAlong([drive(2)]), /left alone for another 60 seconds/);
  assert.equal(sentAt.length, 2, 'nothing is sent while the server is left alone');
  clock.now += 60_000;
  await assert.rejects(provider.unsealedAlong([drive(2)]), /fetch failed/);
  await assert.rejects(provider.unsealedAlong([drive(2)]), /another 120 seconds/);
  clock.now += 120_000;
  await provider.unsealedAlong([drive(2)]);
  await provider.unsealedAlong([drive(3)]);
  assert.equal(sentAt.length, 5);
});

test('a busy server is passed over at once when there is another to ask, and a refused query is no reason to wait', async () => {
  const busy = scripted([429], true);
  await assert.rejects(busy.provider.unsealedAlong([drive(1)]), /HTTP 429/);
  await assert.rejects(busy.provider.unsealedAlong([drive(1)]), /left alone/);
  assert.equal(busy.clock.now, 0);
  const bad = scripted([400]);
  await assert.rejects(bad.provider.unsealedAlong([drive(1)]), /HTTP 400/);
  await bad.provider.unsealedAlong([drive(1)]);
  assert.deepEqual(bad.sentAt, [0, 1000]);
});

test('unsealed roads, fuel stations and what is beside a route are kept for 30 days', async () => {
  const { provider, clock, asked } = scripted([]);
  const checks = () => Promise.all([provider.unsealedAlong([drive(1)]), provider.fuelStations(drive(1)), provider.roadside(drive(1))]);
  await checks(); await checks();
  assert.equal(asked.length, 3);
  clock.now += 29 * 24 * 60 * 60_000;
  await checks();
  assert.equal(asked.length, 3);
  clock.now += 24 * 60 * 60_000;
  await checks();
  assert.equal(asked.length, 6);
});

test('a search someone is waiting for goes ahead of the route checks in the queue', async () => {
  const { provider, asked } = scripted([]);
  await Promise.all([provider.fuelStations(drive(1), 'charging'), provider.fuelStations(drive(2), 'charging'), provider.search({ query: '', near: { latitude: 0, longitude: 0 }, categories: ['fuel'] })]);
  assert.match(asked[1], /"amenity"="fuel"/);
});

test('what anyone can write on the map is trimmed to what a stop accepts, and only web addresses are kept', async () => {
  const websites = ['www.example.test/menu', 'javascript:alert(1)', 'https://example.test/', 'call us'];
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0',
    request: { maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify({ elements: websites.map((website, id) => ({ type: 'node', id, lat: -37.8, lon: 144.9, tags: { name: 'Cafe'.repeat(50), amenity: 'cafe', website, opening_hours: 'x'.repeat(400), description: 'x'.repeat(3000), 'addr:full': 'x'.repeat(600) } })) })) },
  });
  const { data } = await provider.search({ query: '', near: { latitude: -37.8, longitude: 144.9 }, categories: ['cafe'], limit: 5 });
  assert.deepEqual(data.map(p => p.website), ['https://www.example.test/menu', undefined, 'https://example.test/', undefined]);
  for (const place of data) {
    const issues: ValidationIssue[] = [];
    parseStopDetails({ address: place.address, ...(place.website ? { website: place.website } : {}), openingHours: place.openingHours, source: place.source }, issues);
    assert.deepEqual(issues, []);
    assert.equal(place.name.length, 120);
    assert.equal(place.description?.length, 2000);
  }
});

test('the log says once why a server is left alone, not again for each request skipped meanwhile', async t => {
  const lines: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { lines.push(line); });
  const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('late'), { code: 'ETIMEDOUT' }) });
  let now = 0;
  const provider = new OverpassPlacesProvider({
    endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0', now: () => now, sleep: async ms => { now += ms; },
    request: { maxRetries: 0, fetchImpl: async () => { throw refused; } },
  });
  for (let n = 0; n < 3; n++) await provider.unsealedAlong([drive(n)]).catch(error => logProviderFailure('unsealed-roads', error));
  assert.deepEqual(lines, [30, 60].map(seconds => `Trip provider (unsealed roads): overpass.example is left alone for ${seconds} seconds, because: fetch failed (ETIMEDOUT)`));
  logProviderFailure('weather', refused);
  assert.equal(lines[2], 'Trip provider (weather): fetch failed (ETIMEDOUT)');
});

test('an error page with HTTP 200 counts as a broken server: the next one is asked, and the log says what the page said', async t => {
  const lines: string[] = [], asked: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { lines.push(line); });
  const page = '<?xml version="1.0"?><html><head><title>OSM3S Response</title></head><body><p>The data included in this document is from www.openstreetmap.org.</p>\n<p><strong>Error</strong>: runtime error: open64: 2 No such file or directory</p></body></html>';
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    asked.push(url.host);
    return url.host === 'broken.example' ? new Response(page, { headers: { 'content-type': 'text/html' } })
      : url.host === 'refusing.example' ? new Response('', { status: 406 }) : new Response('{"elements":[]}');
  });
  const { places } = createProvidersFromEnv({ PROVIDER_USER_AGENT: 'TripPlanner/1.0', OVERPASS_ENDPOINT: 'https://broken.example/api,https://refusing.example/api,https://good.example/api' });
  for (const n of [1, 2]) assert.deepEqual((await places!.fuelStations!(drive(n))).data, []);
  assert.deepEqual(asked, ['broken.example', 'refusing.example', 'good.example', 'refusing.example', 'good.example']);
  assert.equal(lines[0], 'Trip provider (fuel stations): broken.example is left alone for 30 seconds, because: it returned invalid JSON (HTTP 200, text/html): Error : runtime error: open64: 2 No such file or directory');
  assert.equal(lines[1], 'Trip provider (fuel stations): refusing.example fuel stations request failed (HTTP 406).');
});

test('what is known about a drive survives a restart and a rate limit, and only the new drive is asked for', async t => {
  t.mock.method(console, 'warn', () => {});
  const dir = mkdtempSync(join(tmpdir(), 'trip-checks-')), file = join(dir, 'route-checks.sqlite');
  const road = (n: number) => ({ type: 'way', tags: { surface: 'gravel' }, geometry: [{ lat: -37, lon: 144 + n }, { lat: -37.01, lon: 144 + n }] });
  let limited = false, now = 1_800_000_000_000;
  const asked: string[] = [];
  const start = () => {
    const saved = openSavedChecks(file, () => now)!;
    return { saved, provider: new OverpassPlacesProvider({
      endpoint: 'https://overpass.example/api/interpreter', userAgent: 'TripPlanner/1.0', saved, now: () => now, sleep: async ms => { now += ms; },
      request: { maxRetries: 0, fetchImpl: async (_input, init) => {
        asked.push(new URLSearchParams(String(init?.body)).get('data') || '');
        return limited ? new Response('', { status: 429 }) : new Response(JSON.stringify({ elements: [road(1), road(5)] }));
      } },
    }) };
  };
  try {
    let app = start();
    const first = (await app.provider.unsealedAlong([drive(1), drive(5)])).data;
    assert.deepEqual(first.map(roads => roads!.map(r => r.points[0][1])), [[145], [149]], 'each drive keeps the roads near it');
    app.saved.close();
    limited = true;
    app = start();
    assert.deepEqual((await app.provider.unsealedAlong([drive(5), drive(1)])).data, [first[1], first[0]]);
    assert.equal(asked.length, 1, 'nothing is asked again after a restart');
    assert.deepEqual((await app.provider.unsealedAlong([drive(1), drive(9)])).data, [first[0], null], 'a refused check of a new drive hides nothing');
    assert.ok(asked.slice(1).every(query => query.includes('153.00000') && !query.includes('145.00000')), 'only the new drive is asked for');
    await assert.rejects(app.provider.unsealedAlong([drive(9)]));
    limited = false; now += 60 * 60_000;
    assert.deepEqual((await app.provider.unsealedAlong([drive(1), drive(9)])).data, [first[0], []]);
    app.saved.close();
    writeFileSync(file, 'not a database, so it cannot be one of any use to us here');
    assert.equal(openSavedChecks(file), undefined, 'a broken file never stops the app');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the file of saved checks keeps the newest answers, for as long as asked', () => {
  let now = 1000;
  const saved = openSavedChecks(':memory:', () => now, 2)!;
  for (const key of ['a', 'b', 'c']) { saved.set(key, { key }, 100); now++; }
  assert.deepEqual(['a', 'b', 'c'].map(key => saved.get(key)), [undefined, { key: 'b' }, { key: 'c' }]);
  now += 98;
  assert.deepEqual(['b', 'c'].map(key => saved.get(key)), [undefined, { key: 'c' }]);
  saved.close();
});
