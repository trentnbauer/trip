import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createHandler } from '../app.ts';
import { UnsupportedProviderCapabilityError, type GeocodingProvider, type PlacesProvider, type RoutingProvider, type WeatherProvider } from './contracts.ts';

const providers: { geocoding: GeocodingProvider; places: PlacesProvider; routing: RoutingProvider } = {
  geocoding: {
    search: async input => ({
      data: [{ label: input.query, latitude: -37.8, longitude: 144.9 }],
      metadata: { provider: 'test-geocoder', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  },
  places: {
    search: async input => ({
      data: [{
        id: 'test:1',
        name: 'Test Lookout',
        category: 'scenic_lookout',
        location: { label: 'Test Lookout', latitude: input.near?.latitude ?? 0, longitude: input.near?.longitude ?? 0 },
        source: { provider: 'test-places', providerPlaceId: '1' },
      }],
      metadata: { provider: 'test-places', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  },
  routing: {
    route: async (_from, _to, options) => ({
      data: { distanceMetres: 1000, durationSeconds: 120, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z', attribution: options.roadSurface },
    }),
  },
};
const server = createServer(createHandler({ providers }));
let origin = '';
before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  origin = 'http://127.0.0.1:' + address.port;
});
after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

test('POST /api/providers/geocode validates and returns provider metadata', async () => {
  const response = await fetch(origin + '/api/providers/geocode', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'Melbourne', limit: 3 }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { data: Array<{ label: string }>; metadata: { provider: string } };
  assert.equal(body.data[0].label, 'Melbourne');
  assert.equal(body.metadata.provider, 'test-geocoder');
});

test('POST /api/providers/places requires coordinates and validates filters', async () => {
  const invalid = await fetch(origin + '/api/providers/places', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '', categories: ['not-a-category'] }),
  });
  assert.equal(invalid.status, 400);
  const response = await fetch(origin + '/api/providers/places', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '', near: { latitude: -37.8, longitude: 144.9 }, categories: ['scenic_lookout'], limit: 5 }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { data: Array<{ name: string }> };
  assert.equal(body.data[0].name, 'Test Lookout');
});

test('POST /api/providers/route validates locations and route preferences', async () => {
  const response = await fetch(origin + '/api/providers/route', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      from: { label: 'A', latitude: -37.8, longitude: 144.9 },
      to: { label: 'B', latitude: -37.9, longitude: 145.0 },
      options: { avoidTolls: false, roadSurface: 'any' },
    }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { data: { distanceMetres: number }; metadata: { provider: string } };
  assert.equal(body.data.distanceMetres, 1000);
  assert.equal(body.metadata.provider, 'test-router');
});


test('POST /api/providers/route-alternatives returns provider-backed route choices', async () => {
  const alternativesProvider: RoutingProvider = {
    ...providers.routing,
    routeAlternatives: async (_from, _to, _options, maxAlternatives) => ({
      data: Array.from({ length: maxAlternatives }, (_, index) => ({
        distanceMetres: 1000 + index * 100,
        durationSeconds: 120 - index * 10,
        provider: 'test-router',
        calculatedAt: '2026-12-20T00:00:00.000Z',
      })),
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const serverWithAlternatives = createServer(createHandler({ providers: { ...providers, routing: alternativesProvider } }));
  await new Promise<void>(resolve => serverWithAlternatives.listen(0, '127.0.0.1', resolve));
  const address = serverWithAlternatives.address() as AddressInfo;
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/providers/route-alternatives', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        from: { label: 'A', latitude: -37.8, longitude: 144.9 },
        to: { label: 'B', latitude: -37.9, longitude: 145.0 },
        options: { avoidTolls: false, roadSurface: 'any' },
        maxAlternatives: 2,
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: Array<{ distanceMetres: number }> };
    assert.deepEqual(body.data.map(route => route.distanceMetres), [1000, 1100]);
  } finally {
    await new Promise<void>((resolve, reject) => serverWithAlternatives.close(error => error ? reject(error) : resolve()));
  }
});

test('route-alternatives validates limits and reports unsupported providers', async () => {
  const invalid = await fetch(origin + '/api/providers/route-alternatives', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      from: { label: 'A', latitude: -37.8, longitude: 144.9 },
      to: { label: 'B', latitude: -37.9, longitude: 145.0 },
      options: { avoidTolls: false, roadSurface: 'any' }, maxAlternatives: 4,
    }),
  });
  assert.equal(invalid.status, 400);
  const unsupportedServer = createServer(createHandler({ providers }));
  await new Promise<void>(resolve => unsupportedServer.listen(0, '127.0.0.1', resolve));
  const address = unsupportedServer.address() as AddressInfo;
  try {
    const unsupported = await fetch('http://127.0.0.1:' + address.port + '/api/providers/route-alternatives', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        from: { label: 'A', latitude: -37.8, longitude: 144.9 },
        to: { label: 'B', latitude: -37.9, longitude: 145.0 },
        options: { avoidTolls: false, roadSurface: 'any' },
      }),
    });
    assert.equal(unsupported.status, 422);
  } finally {
    await new Promise<void>((resolve, reject) => unsupportedServer.close(error => error ? reject(error) : resolve()));
  }
});

test('provider endpoints enforce POST and JSON request bodies', async () => {
  const method = await fetch(origin + '/api/providers/geocode');
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  const contentType = await fetch(origin + '/api/providers/geocode', { method: 'POST', body: '{}' });
  assert.equal(contentType.status, 415);
  const invalidJson = await fetch(origin + '/api/providers/geocode', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  });
  assert.equal(invalidJson.status, 400);
});

test('unconfigured providers and upstream failures both return 503, and say which it is', async () => {
  const unconfigured = createServer(createHandler());
  await new Promise<void>(resolve => unconfigured.listen(0, '127.0.0.1', resolve));
  const address = unconfigured.address() as AddressInfo;
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/providers/geocode', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'Melbourne' }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json() as { notConfigured?: boolean }).notConfigured, true, 'the app turns the feature off');
  } finally {
    await new Promise<void>((resolve, reject) => unconfigured.close(error => error ? reject(error) : resolve()));
  }

  const failing = createServer(createHandler({ providers: {
    geocoding: { search: async () => { throw new Error('upstream detail must not leak'); } },
  } }));
  await new Promise<void>(resolve => failing.listen(0, '127.0.0.1', resolve));
  const failingAddress = failing.address() as AddressInfo;
  try {
    const response = await fetch('http://127.0.0.1:' + failingAddress.port + '/api/providers/geocode', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'Melbourne' }),
    });
    assert.equal(response.status, 503);
    const text = await response.text();
    assert.doesNotMatch(text, /upstream detail|notConfigured/);
    assert.match(text, /address search/, 'the message names what failed');
  } finally {
    await new Promise<void>((resolve, reject) => failing.close(error => error ? reject(error) : resolve()));
  }
});

test('unsupported provider capabilities return 422 rather than an upstream failure', async () => {
  const limited = createServer(createHandler({ providers: {
    geocoding: { search: async () => { throw new UnsupportedProviderCapabilityError('Proximity bias is unsupported.'); } },
  } }));
  await new Promise<void>(resolve => limited.listen(0, '127.0.0.1', resolve));
  const address = limited.address() as AddressInfo;
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/providers/geocode', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'Melbourne', near: { latitude: -37.8, longitude: 144.9 } }),
    });
    assert.equal(response.status, 422);
  } finally {
    await new Promise<void>((resolve, reject) => limited.close(error => error ? reject(error) : resolve()));
  }
});

test('invalid provider response envelopes return 503', async () => {
  const invalid = createServer(createHandler({ providers: {
    geocoding: { search: async () => ({ data: [], metadata: { provider: '', retrievedAt: 'not-a-date' } }) as never },
  } }));
  await new Promise<void>(resolve => invalid.listen(0, '127.0.0.1', resolve));
  const address = invalid.address() as AddressInfo;
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/providers/geocode', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'Melbourne' }),
    });
    assert.equal(response.status, 503);
  } finally {
    await new Promise<void>((resolve, reject) => invalid.close(error => error ? reject(error) : resolve()));
  }
});

test('POST /api/providers/unsealed-roads checks the box and says when the places server cannot list roads', async () => {
  const post = (body: unknown) => fetch(origin + '/api/providers/unsealed-roads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ south: -37.7, west: 144, north: -37.4, east: 144.3 })).status, 422, 'the test places provider has no unsealed roads');
  assert.equal((await post({ south: -37.7, west: 144, north: -36, east: 144.3 })).status, 400, 'too big an area');
  assert.equal((await post({ south: -37.4, west: 144, north: -37.7, east: 144.3 })).status, 400, 'upside down');
  const withRoads = createServer(createHandler({ providers: { ...providers, places: { ...providers.places, unsealedRoads: async () => ({ data: [{ surface: 'gravel', points: [[-37.5, 144.1], [-37.51, 144.12]] }], metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } }), unsealedAlong: async (paths: unknown[]) => ({ data: paths.map(() => []), metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } }) } } }));
  await new Promise<void>(resolve => withRoads.listen(0, '127.0.0.1', resolve));
  try {
    const port = (withRoads.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/providers/unsealed-roads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ south: -37.7, west: 144, north: -37.4, east: 144.3 }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { data: Array<{ surface: string }> }).data[0].surface, 'gravel');
    const along = (...paths: unknown[]) => fetch(`http://127.0.0.1:${port}/api/providers/unsealed-roads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }) });
    assert.equal((await along([[-37.5, 144.1], [-37.6, 144.2]])).status, 200, 'along a day\'s route');
    assert.equal((await along([[-37.5, 144.1]])).status, 400, 'a path needs two points');
    assert.equal((await along()).status, 400, 'no paths');
    assert.equal((await along(...Array.from({ length: 4 }, () => Array.from({ length: 151 }, () => [-37.5, 144.1])))).status, 400, 'too many points in all');
  } finally { await new Promise<void>(resolve => withRoads.close(() => resolve())); }
});

test('POST /api/providers/fuel-stations checks the path and says when the places server cannot list stations', async () => {
  const post = (body: unknown) => fetch(origin + '/api/providers/fuel-stations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const path = [[-37.5, 144.1], [-37.9, 143.8]];
  assert.equal((await post({ path })).status, 422, 'the test places provider has no fuel stations');
  assert.equal((await post({ path: [[-37.5, 144.1]] })).status, 400, 'one point is not a path');
  assert.equal((await post({ path: [[-37.5, 144.1], [95, 144]] })).status, 400, 'a latitude off the map');
  assert.equal((await post({ path: Array.from({ length: 201 }, () => [-37.5, 144.1]) })).status, 400, 'too long');
  assert.equal((await post({ path, kind: 'hydrogen' })).status, 400, 'fuel or charging only');
  const withFuel = createServer(createHandler({ providers: { ...providers, places: { ...providers.places, fuelStations: async (p: Array<[number, number]>, kind?: string) => ({ data: kind === 'charging' ? [p[1]] : [p[0]], metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } }) } } }));
  await new Promise<void>(resolve => withFuel.listen(0, '127.0.0.1', resolve));
  try {
    const port = (withFuel.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/providers/fuel-stations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json() as { data: unknown }).data, [[-37.5, 144.1]]);
    const charging = await fetch(`http://127.0.0.1:${port}/api/providers/fuel-stations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, kind: 'charging' }) });
    assert.deepEqual((await charging.json() as { data: unknown }).data, [[-37.9, 143.8]]);
  } finally { await new Promise<void>(resolve => withFuel.close(() => resolve())); }
});

test('POST /api/providers/roadside checks the path and lists what is beside it', async () => {
  const post = (base: string, body: unknown) => fetch(base + '/api/providers/roadside', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const path = [[-37.5, 144.1], [-37.9, 143.8]];
  assert.equal((await post(origin, { path })).status, 422, 'the test places provider cannot list them');
  assert.equal((await post(origin, { path: [[-37.5, 144.1]] })).status, 400, 'one point is not a path');
  const place = { kinds: ['fuel' as const], name: 'Ampol', latitude: -37.6, longitude: 144 };
  const withRoadside = createServer(createHandler({ providers: { ...providers, places: { ...providers.places, roadside: async () => ({ data: [place], metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } }) } } }));
  await new Promise<void>(resolve => withRoadside.listen(0, '127.0.0.1', resolve));
  try {
    const response = await post(`http://127.0.0.1:${(withRoadside.address() as AddressInfo).port}`, { path });
    assert.deepEqual((await response.json() as { data: unknown }).data, [place]);
  } finally { await new Promise<void>(resolve => withRoadside.close(() => resolve())); }
});

test('POST /api/providers/speed-limits checks the path and lists the roads beside it', async () => {
  const post = (base: string, body: unknown) => fetch(base + '/api/providers/speed-limits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const path: Array<[number, number]> = [[-37.5, 144.1], [-37.9, 143.8]];
  assert.equal((await post(origin, { path })).status, 422, 'the test places provider cannot list them');
  assert.equal((await post(origin, { path: [[-37.5, 144.1]] })).status, 400, 'one point is not a path');
  const road = { id: 1, points: path, limit: 80, back: 80 };
  const withLimits = createServer(createHandler({ providers: { ...providers, places: { ...providers.places, speedLimits: async () => ({ data: [road], metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } }) } } }));
  await new Promise<void>(resolve => withLimits.listen(0, '127.0.0.1', resolve));
  try {
    const response = await post(`http://127.0.0.1:${(withLimits.address() as AddressInfo).port}`, { path });
    assert.deepEqual((await response.json() as { data: unknown }).data, [road]);
  } finally { await new Promise<void>(resolve => withLimits.close(() => resolve())); }
});

test('POST /api/providers/weather checks the date and answers the forecast', async () => {
  const off = await fetch(origin + '/api/providers/weather', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ latitude: -38, longitude: 144, date: '2026-12-23' }) });
  assert.equal(off.status, 503);
  const weather: WeatherProvider = { forecast: async (_at, date) => ({ data: { date, code: 3, maxC: 20 }, metadata: { provider: 'test-weather', retrievedAt: '2026-12-20T00:00:00.000Z' } }) };
  const withWeather = createServer(createHandler({ providers: { ...providers, weather } }));
  await new Promise<void>(resolve => withWeather.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (withWeather.address() as AddressInfo).port + '/api/providers/weather';
  const post = (body: unknown) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const ok = await post({ latitude: -38, longitude: 144, date: '2026-12-23' });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json() as { data: unknown }).data, { date: '2026-12-23', code: 3, maxC: 20 });
    assert.equal((await post({ latitude: -38, longitude: 144, date: 'soon' })).status, 400);
    assert.equal((await post({ latitude: 95, longitude: 144, date: '2026-12-23' })).status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => withWeather.close(error => error ? reject(error) : resolve()));
  }
});

test('POST /api/providers/photos needs a named place and answers its photos', async () => {
  const post = (base: string, body: unknown) => fetch(base + '/api/providers/photos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const place = { label: 'Hanging Rock', latitude: -37.33, longitude: 144.595 };
  const off = await post(origin, place);
  assert.equal(off.status, 503);
  assert.equal((await off.json() as { notConfigured?: boolean }).notConfigured, true);
  const photo = { thumbUrl: 'https://thumb.wikimedia.org/a.jpg', pageUrl: 'https://commons.wikimedia.org/wiki/File:A.jpg', title: 'Hanging Rock', license: 'CC0' };
  const asked: unknown[] = [];
  const withPhotos = createServer(createHandler({ providers: { ...providers, photos: { photos: async (name, at) => { asked.push([name, at.latitude]); return { data: [photo], metadata: { provider: 'test-photos', retrievedAt: '2026-12-20T00:00:00.000Z' } }; } } } }));
  await new Promise<void>(resolve => withPhotos.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (withPhotos.address() as AddressInfo).port;
  try {
    const ok = await post(base, place);
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json() as { data: unknown }).data, [photo]);
    assert.deepEqual(asked, [['Hanging Rock', -37.33]]);
    assert.equal((await post(base, { ...place, label: 'x'.repeat(300) })).status, 200, 'as long as a stop can have');
    for (const bad of [{ ...place, label: ' ' }, { ...place, latitude: 95 }, { ...place, label: 'x'.repeat(301) }, []]) assert.equal((await post(base, bad)).status, 400);
  } finally { await new Promise<void>(resolve => withPhotos.close(() => resolve())); }
});

test('POST /api/providers/route with relax drops only what the server cannot promise', async () => {
  const asked: string[] = [];
  const strict = createServer(createHandler({ providers: { routing: { route: async (from, to, options) => {
    asked.push(`${options.roadSurface} ${options.avoidTolls}`);
    if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('No road surfaces here.');
    return providers.routing.route(from, to, options);
  } } } }));
  await new Promise<void>(resolve => strict.listen(0, '127.0.0.1', resolve));
  try {
    const post = (extra: object) => fetch(`http://127.0.0.1:${(strict.address() as AddressInfo).port}/api/providers/route`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: { label: 'A', latitude: -37.8, longitude: 144.9 }, to: { label: 'B', latitude: -37.9, longitude: 145 }, options: { avoidTolls: true, roadSurface: 'sealed_only' }, ...extra }) });
    assert.equal((await post({})).status, 422);
    assert.equal((await post({ relax: true })).status, 200);
    assert.deepEqual(asked, ['sealed_only true', 'sealed_only true', 'any true'], 'tolls are still avoided');
  } finally { await new Promise<void>(resolve => strict.close(() => resolve())); }
});

test('route-matrix gives drive times, from straight lines when no routing server can', async () => {
  const points = [{ latitude: -37.8, longitude: 144.9 }, { latitude: -37.9, longitude: 145 }], options = { avoidTolls: true, roadSurface: 'sealed_only' };
  const ask = async (routing: RoutingProvider | undefined, body: unknown) => {
    const server = createServer(createHandler({ providers: { routing } }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/providers/route-matrix', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as any };
    } finally { await new Promise(resolve => server.close(resolve)); }
  };
  const table: RoutingProvider = { ...providers.routing!, durations: async (_, asked) => {
    if (asked.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('no');
    return { data: [[0, 5], [6, 0]], metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' } };
  } };
  assert.deepEqual((await ask(table, { points, options })).body.data, [[0, 5], [6, 0]], 'a rule the server cannot follow is dropped');
  for (const routing of [undefined, providers.routing, { ...table, durations: async () => { throw new Error('down'); } }]) {
    const { status, body } = await ask(routing, { points, options });
    assert.deepEqual([status, body.metadata.provider, body.data[0][0]], [200, 'straight-line', 0]);
    assert.ok(body.data[0][1] > 800 && body.data[0][1] < 900, String(body.data[0][1]));
  }
  for (const body of [{ points: points.slice(1), options }, { points: Array(51).fill(points[0]), options }, { points: [points[0], { latitude: 99, longitude: 0 }], options }, { points }, []]) assert.equal((await ask(table, body)).status, 400);
});

test('POST /api/providers/google-maps-link reads a link, and says what is wrong with one it can\'t use', async () => {
  const send = async (body: unknown) => { const r = await fetch(origin + '/api/providers/google-maps-link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
  assert.deepEqual(await send({ link: 'https://www.google.com/maps/dir/Geelong/-38.3,144.3/' }), { status: 200, body: { places: [{ name: 'Geelong', latitude: -37.8, longitude: 144.9 }, { name: '', latitude: -38.3, longitude: 144.3 }], skipped: 0 } });
  for (const link of [undefined, '', 5, 'x'.repeat(9000), 'https://example.com/maps/place/x']) assert.equal((await send({ link })).status, 400);
  const list = await send({ link: 'https://www.google.com/maps/placelists/list/abc' });
  assert.equal(list.status, 422);
  assert.match(list.body.error, /saved list/);
});
