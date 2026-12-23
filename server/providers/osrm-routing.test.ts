import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OsrmRoutingProvider, tollMetres, tollPlaces } from './osrm-routing.ts';
import { UnsupportedProviderCapabilityError } from './contracts.ts';
import type { Location } from '../trips/model.ts';
const origin: Location = { label: 'Origin', latitude: -37.8136, longitude: 144.9631 };
const destination: Location = { label: 'Destination', latitude: -37.8199, longitude: 144.9680 };
const options = { avoidTolls: false, roadSurface: 'any' as const };
function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}
test('maps OSRM driving route distance, duration, geometry and provenance', async () => {
  let requested: URL | undefined;
  const provider = new OsrmRoutingProvider({
    baseUrl: 'https://routing.example/route', now: () => new Date('2027-01-02T03:04:05.000Z'),
    cacheNow: () => Date.parse('2027-01-02T03:04:05.000Z'),
    request: { maxRetries: 0, fetchImpl: async input => {
      requested = new URL(String(input));
      return response({ code: 'Ok', routes: [{ distance: 1234.5, duration: 321, geometry: 'encoded-polyline' }] });
    } },
  });
  const result = await provider.route(origin, destination, options);
  assert.equal(requested?.pathname, '/route/route/v1/driving/144.9631,-37.8136;144.968,-37.8199');
  assert.equal(requested?.searchParams.get('overview'), 'full');
  assert.equal(requested?.searchParams.get('geometries'), 'polyline');
  assert.deepEqual(result.data, { distanceMetres: 1234.5, durationSeconds: 321, geometry: 'encoded-polyline', provider: 'osrm', calculatedAt: '2027-01-02T03:04:05.000Z' });
  assert.deepEqual(result.metadata, { provider: 'osrm', retrievedAt: '2027-01-02T03:04:05.000Z', expiresAt: '2027-01-02T03:09:05.000Z', attribution: '© OpenStreetMap contributors' });
});

test('returns up to three route alternatives with independent route metrics', async () => {
  let requested: URL | undefined;
  const provider = new OsrmRoutingProvider({
    baseUrl: 'https://routing.example',
    now: () => new Date('2027-01-02T03:04:05.000Z'),
    request: { maxRetries: 0, fetchImpl: async input => {
      requested = new URL(String(input));
      return response({ code: 'Ok', routes: [
        { distance: 1000, duration: 100, geometry: 'primary' },
        { distance: 1200, duration: 90, geometry: 'faster' },
        { distance: 900, duration: 140, geometry: 'shorter' },
      ] });
    } },
  });
  const result = await provider.routeAlternatives(origin, destination, options, 3);
  assert.equal(requested?.searchParams.get('alternatives'), '3');
  assert.deepEqual(result.data.map(route => [route.distanceMetres, route.durationSeconds, route.geometry]), [
    [1000, 100, 'primary'], [1200, 90, 'faster'], [900, 140, 'shorter'],
  ]);
  assert.ok(result.data.every(route => route.provider === 'osrm'));
});

test('validates route alternative limits and caches successful alternatives', async () => {
  let calls = 0;
  const provider = new OsrmRoutingProvider({
    baseUrl: 'https://routing.example',
    request: { maxRetries: 0, fetchImpl: async () => {
      calls++;
      return response({ code: 'Ok', routes: [{ distance: 100, duration: 20, geometry: 'encoded' }] });
    } },
  });
  await assert.rejects(provider.routeAlternatives(origin, destination, options, 0), /between one and three/i);
  await assert.rejects(provider.routeAlternatives(origin, destination, options, 4), /between one and three/i);
  const first = await provider.routeAlternatives(origin, destination, options, 2);
  const second = await provider.routeAlternatives(origin, destination, options, 2);
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
});

test('supports a custom provider identifier', async () => {
  const provider = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', providerName: 'regional-osrm', request: { maxRetries: 0, fetchImpl: async () => response({ code: 'Ok', routes: [{ distance: 1, duration: 2, geometry: 'x' }] }) } });
  const result = await provider.route(origin, destination, options);
  assert.equal(result.data.provider, 'regional-osrm');
  assert.equal(result.metadata.provider, 'regional-osrm');
});
test('avoids tolls with exclude=toll, and says so when the server cannot', async () => {
  let requested: URL | undefined;
  const ok = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async input => {
    requested = new URL(String(input));
    return response({ code: 'Ok', routes: [{ distance: 10, duration: 5, geometry: 'g' }] });
  } } });
  await ok.route(origin, destination, { ...options, avoidTolls: true });
  assert.equal(requested?.searchParams.get('exclude'), 'toll');
  await ok.route(origin, destination, options);
  assert.equal(requested?.searchParams.has('exclude'), false);
  await ok.routeAlternatives(origin, destination, { ...options, avoidTolls: true }, 2);
  assert.equal(requested?.searchParams.get('exclude'), 'toll');
  const noProfile = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async () => response({ code: 'InvalidValue' }, 400) } });
  await assert.rejects(noProfile.route(origin, destination, { ...options, avoidTolls: true }), (error: Error) => error instanceof UnsupportedProviderCapabilityError);
  await assert.rejects(noProfile.route(origin, destination, options), /HTTP 400/);
});
test('rejects road-surface constraints it cannot guarantee', async () => {
  const provider = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { fetchImpl: async () => response({}) } });
  await assert.rejects(provider.route(origin, destination, { ...options, roadSurface: 'sealed_only' }), /cannot guarantee the requested road-surface/i);
  await assert.rejects(provider.route(origin, destination, { ...options, roadSurface: 'sealed_preferred' }), /cannot guarantee the requested road-surface/i);
});
test('validates the base URL and origin/destination coordinates', async () => {
  assert.throws(() => new OsrmRoutingProvider({ baseUrl: 'file:///tmp/osrm' }), /HTTP or HTTPS/i);
  assert.throws(() => new OsrmRoutingProvider({ baseUrl: '' }), /base URL is required/i);
  const provider = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { fetchImpl: async () => response({}) } });
  await assert.rejects(provider.route({ ...origin, latitude: 91 }, destination, options), /Origin must contain valid/i);
  await assert.rejects(provider.route(origin, { ...destination, longitude: 181 }, options), /Destination must contain valid/i);
});
test('rejects HTTP failures, invalid JSON and unusable routes', async () => {
  const unavailable = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async () => new Response('unavailable', { status: 503 }) } });
  await assert.rejects(unavailable.route(origin, destination, options), /HTTP 503/i);
  const malformed = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async () => response({ code: 'NoRoute', routes: [] }) } });
  await assert.rejects(malformed.route(origin, destination, options), /did not return a usable route/i);
  const invalidJson = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async () => new Response('not json') } });
  await assert.rejects(invalidJson.route(origin, destination, options), /invalid JSON/i);
});

test('caches successful route results until their configured TTL expires', async () => {
  let clock = 1000;
  let calls = 0;
  const provider = new OsrmRoutingProvider({
    baseUrl: 'https://routing.example',
    now: () => new Date(clock),
    cacheNow: () => clock,
    cacheTtlMs: 500,
    request: { maxRetries: 0, fetchImpl: async () => {
      calls++;
      return response({ code: 'Ok', routes: [{ distance: 100, duration: 20, geometry: 'encoded' }] });
    } },
  });
  const first = await provider.route(origin, destination, options);
  const second = await provider.route(origin, destination, options);
  assert.equal(calls, 1);
  assert.equal(first.metadata.expiresAt, new Date(1500).toISOString());
  assert.deepEqual(second, first);
  clock = 1500;
  await provider.route(origin, destination, options);
  assert.equal(calls, 2);
});

test('returns turn steps for driving mode and drops malformed ones', async () => {
  let requested: URL | undefined;
  const provider = new OsrmRoutingProvider({
    baseUrl: 'https://routing.example',
    request: { maxRetries: 0, fetchImpl: async input => {
      requested = new URL(String(input));
      return response({ code: 'Ok', routes: [{ distance: 900, duration: 90, geometry: 'g', legs: [{ steps: [
        { name: 'Hesse St', distance: 400, maneuver: { type: 'depart', location: [144.66, -38.26] } },
        { name: 'Bellarine Hwy', distance: 500, maneuver: { type: 'turn', modifier: 'right', location: [144.65, -38.25] } },
        { name: 'Bad', distance: 1, maneuver: { type: '<script>', location: [144.65, -38.25] } },
        { name: '', distance: 0, maneuver: { type: 'arrive', location: [999, -38.2] } },
        { name: '', distance: 0, maneuver: { type: 'roundabout', modifier: 'left', exit: 2, location: [144.64, -38.24] } },
      ] }] }] });
    } },
  });
  const result = await provider.route(origin, destination, options);
  assert.equal(requested?.searchParams.get('steps'), 'true');
  assert.deepEqual((result.data as { steps?: unknown }).steps, [
    { type: 'depart', name: 'Hesse St', distanceMetres: 400, at: [-38.26, 144.66] },
    { type: 'turn', modifier: 'right', name: 'Bellarine Hwy', distanceMetres: 500, at: [-38.25, 144.65] },
    { type: 'roundabout', modifier: 'left', exit: 2, name: '', distanceMetres: 0, at: [-38.24, 144.64] },
  ]);
});

test('counts the metres of steps that pass a toll intersection', async () => {
  const step = (distance: number, classes?: string[]) => ({ distance, maneuver: { type: 'turn', location: [144.9, -37.8] }, intersections: [{ ...(classes ? { classes } : {}) }] });
  const legs = [{ steps: [step(1000), step(2500.4, ['motorway', 'toll']), step(300, ['toll']), step(200, ['ferry'])] }];
  assert.equal(tollMetres(legs), 2800);
  assert.equal(tollMetres([{ steps: [step(500), step(100, ['motorway'])] }]), 0);
  assert.equal(tollMetres([{ steps: [step(500)] }]), undefined, 'a router that sends no classes says nothing');
  assert.equal(tollMetres([{}]), undefined);
  const provider = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async () => response({ code: 'Ok', routes: [{ distance: 4000, duration: 300, geometry: 'g', legs }] }) } });
  assert.equal((await provider.route(origin, destination, options)).data.tollMetres, 2800);
  const two = new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async url => {
    assert.equal(new URL(String(url)).searchParams.get('steps'), 'true', 'toll classes come with the steps');
    return response({ code: 'Ok', routes: [{ distance: 4000, duration: 300, geometry: 'g', legs }, { distance: 5000, duration: 400, geometry: 'h', legs: [{ steps: [step(5000)] }] }] });
  } } });
  assert.deepEqual((await two.routeAlternatives(origin, destination, options, 2)).data.map(r => r.tollMetres), [2800, undefined], 'each alternative has its own tolls');
});

test('finds the middle of each toll road, skipping unusable positions', () => {
  const step = (toll: boolean, ...at: unknown[]) => ({ distance: 100, intersections: at.map(location => ({ location, classes: toll ? ['toll'] : [] })) });
  assert.deepEqual(tollPlaces([{ steps: [step(true, [144.1, -37]), step(true, [144.2, -37], [144.3, -37]), step(false, [144.4, -37]), step(true, [144.5, -37], [999, -37], null)] }]),
    [[-37, 144.2], [-37, 144.5]]);
  assert.deepEqual(tollPlaces(undefined), []);
});

test('drive times between every two points come from one table request', async () => {
  let requested: URL | undefined;
  const table = (durations: unknown, status = 200) => new OsrmRoutingProvider({ baseUrl: 'https://routing.example', request: { maxRetries: 0, fetchImpl: async input => { requested = new URL(String(input)); return response({ code: 'Ok', durations }, status); } } });
  const { data } = await table([[0, 60], [90, 0]]).durations([origin, destination], { ...options, avoidTolls: true });
  assert.deepEqual(data, [[0, 60], [90, 0]]);
  assert.equal(requested?.pathname, `/table/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`);
  assert.equal(requested?.searchParams.get('exclude'), 'toll');
  await assert.rejects(table([[0, null], [90, 0]]).durations([origin, destination], options), /every pair/);
  await assert.rejects(table([[0, 60]]).durations([origin, destination], options), /every pair/);
  await assert.rejects(table([], 400).durations([origin, destination], { ...options, avoidTolls: true }), UnsupportedProviderCapabilityError);
  await assert.rejects(table([]).durations([origin, destination], { ...options, roadSurface: 'sealed_only' }), UnsupportedProviderCapabilityError);
});
