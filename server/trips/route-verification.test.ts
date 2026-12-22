import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Place, Trip } from './model.ts';
import { verifySuggestionRoutes } from './route-verification.ts';
import { UnsupportedProviderCapabilityError, type AiItinerarySuggestion, type RoutingProvider } from '../providers/contracts.ts';

const trip: Trip = {
  id: 'trip-1', name: 'Test', status: 'draft',
  startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  preferences: {
    dailyDrivingTargetMinutes: 180,
    dailyDrivingMaxMinutes: 30,
    roadSurface: 'any',
    interests: [], exclusions: [], requiredStops: [],
    lunchWindow: { start: '11:00', end: '14:00' },
    dinnerWindow: { start: '17:00', end: '20:00' },
  },
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};
const places: Place[] = [
  { id: 'p1', name: 'One', category: 'attraction', location: { label: 'One', latitude: -37.81, longitude: 144.91 }, source: { provider: 'test' } },
  { id: 'p2', name: 'Two', category: 'attraction', location: { label: 'Two', latitude: -37.82, longitude: 144.92 }, source: { provider: 'test' } },
];
const suggestion: AiItinerarySuggestion = { days: [{ dayNumber: 1, placeIds: ['p1', 'p2'] }], warnings: [] };
const metadata = { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z', expiresAt: '2026-12-20T00:05:00.000Z' };

test('estimates ordered route legs and aggregates distance and driving time', async () => {
  let calls = 0;
  let requestedAvoidTolls: boolean | undefined;
  const provider: RoutingProvider = {
    route: async (_from, _to, options) => {
      calls++;
      requestedAvoidTolls = options.avoidTolls;
      return {
        data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
        metadata,
      };
    },
  };
  const result = await verifySuggestionRoutes(trip, [], suggestion, places, provider);
  assert.equal(calls, 3);
  assert.equal(requestedAvoidTolls, true);
  assert.equal(result.status, 'complete');
  assert.equal(result.totalDistanceMetres, 3000);
  assert.equal(result.totalDrivingSeconds, 1800);
  assert.equal(result.withinDailyMax, true);
  assert.deepEqual(result.days[0].segments.map(segment => [segment.from.label, segment.to.label]), [['Start', 'One'], ['One', 'Two'], ['Two', 'Start']], 'a trip with no destination is a loop, so it drives home');
});

test('flags estimated daily driving above the configured maximum', async () => {
  const provider: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 1200, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata,
    }),
  };
  const result = await verifySuggestionRoutes(trip, [], suggestion, places, provider);
  assert.equal(result.status, 'complete');
  assert.equal(result.withinDailyMax, false);
  assert.ok(result.warnings.some(warning => warning.includes('day 1')));
});

test('reports missing, unsupported and failed route providers without fabricating estimates', async () => {
  const missing = await verifySuggestionRoutes(trip, [], suggestion, places);
  assert.equal(missing.status, 'not_configured');
  assert.equal(missing.withinDailyMax, null);

  const unsupported: RoutingProvider = {
    route: async () => { throw new UnsupportedProviderCapabilityError('unsupported road surface'); },
  };
  const unsupportedResult = await verifySuggestionRoutes(trip, [], suggestion, places, unsupported);
  assert.equal(unsupportedResult.status, 'unsupported');
  assert.equal(unsupportedResult.days[0].segments.length, 0);

  const failed: RoutingProvider = { route: async () => { throw new Error('upstream unavailable'); } };
  const failedResult = await verifySuggestionRoutes(trip, [], suggestion, places, failed);
  assert.equal(failedResult.status, 'partial');
  assert.equal(failedResult.totalDistanceMetres, 0);
});

test('retains successful partial route segments when a later request fails', async () => {
  let calls = 0;
  const provider: RoutingProvider = {
    route: async () => {
      calls++;
      if (calls === 2) throw new Error('upstream unavailable');
      return {
        data: { distanceMetres: 1500, durationSeconds: 900, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
        metadata,
      };
    },
  };
  const result = await verifySuggestionRoutes(trip, [], suggestion, places, provider);
  assert.equal(result.status, 'partial');
  assert.equal(result.totalDistanceMetres, 1500);
  assert.equal(result.totalDrivingSeconds, 900);
  assert.equal(result.days[0].segments.length, 1);
  assert.equal(result.withinDailyMax, null);
});

test('a road-surface preference the router can’t honour falls back to plain routing; "sealed only" does not', async () => {
  const router: RoutingProvider = {
    route: async (from, to, options) => {
      if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('unsupported road surface');
      return { data: { distanceMetres: 1000, durationSeconds: 60, provider: 'test-router', calculatedAt: metadata.retrievedAt, geometry: { type: 'LineString', coordinates: [[from.longitude, from.latitude], [to.longitude, to.latitude]] } }, metadata } as never;
    },
  };
  const preferred = await verifySuggestionRoutes({ ...trip, preferences: { ...trip.preferences, roadSurface: 'sealed_preferred' } }, [], suggestion, places, router);
  assert.equal(preferred.status, 'complete');
  const only = await verifySuggestionRoutes({ ...trip, preferences: { ...trip.preferences, roadSurface: 'sealed_only' } }, [], suggestion, places, router);
  assert.equal(only.status, 'unsupported');
});

test('a router that refuses to avoid tolls, as public OSRM servers do, still gives a complete draft', async () => {
  const router: RoutingProvider = {
    route: async (from, to, options) => {
      if (options.roadSurface !== 'any' || options.avoidTolls) throw new UnsupportedProviderCapabilityError('unsupported');
      return { data: { distanceMetres: 1000, durationSeconds: 60, provider: 'test-router', calculatedAt: metadata.retrievedAt, geometry: { type: 'LineString', coordinates: [[from.longitude, from.latitude], [to.longitude, to.latitude]] } }, metadata } as never;
    },
  };
  const result = await verifySuggestionRoutes({ ...trip, preferences: { ...trip.preferences, roadSurface: 'sealed_preferred' } }, [], suggestion, places, router);
  assert.equal(result.status, 'complete');
});
