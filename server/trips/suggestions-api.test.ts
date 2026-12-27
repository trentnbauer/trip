import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { straightLineMetres } from './route-refresh.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import { ProviderHttpError } from '../providers/openai-compatible.ts';
import type { AiLogEntry } from '../providers/ai-log.ts';
import type { Place } from './model.ts';
import { UnsupportedProviderCapabilityError, type AiItineraryRequest, type AiPlaceIdeasRequest, type GeocodingProvider, type ItinerarySuggestionProvider, type PlacesProvider, type PlacesSearch, type RoutingProvider } from '../providers/contracts.ts';

const place = (id: string, name: string): Place => ({
  id, name, category: 'scenic_lookout',
  location: { label: name, latitude: -37.81, longitude: 144.91, providerPlaceId: id },
  source: { provider: 'test-places', providerPlaceId: id },
});
const providerMetadata = { provider: 'test-places', retrievedAt: '2026-12-20T00:00:00.000Z', expiresAt: '2026-12-20T00:15:00.000Z' };

async function startSuggestionApi(t: { after(fn: () => void | Promise<void>): void }, options: {
  requiredStops?: string[];
  includeSavedStop?: boolean;
  places?: PlacesProvider;
  aiLog?: (entry: AiLogEntry) => Promise<void>;
  geocoding?: GeocodingProvider;
  itinerary?: ItinerarySuggestionProvider;
  routing?: RoutingProvider;
  dailyDrivingMaxMinutes?: number;
  interests?: string[];
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-suggestions-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Suggestion test',
    startDate: '2027-03-12',
    endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
    preferences: {
      interests: options.interests ?? ['scenic'],
      exclusions: ['Closed'],
      requiredStops: options.requiredStops ?? ['Scenic View'],
      dailyDrivingTargetMinutes: 180,
      dailyDrivingMaxMinutes: options.dailyDrivingMaxMinutes ?? 300,
    },
  });
  if (!parsed.ok) throw new Error('Test trip input was invalid.');
  const trip = store.create(parsed.value);
  let savedDayId: string | undefined;
  if (options.includeSavedStop !== false) {
    const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
    savedDayId = day.id;
    const stop = store.createStop({
      name: 'Saved Stop', category: 'attraction',
      location: { label: 'Saved Stop', latitude: -37.82, longitude: 144.92 },
      durationMinutes: 30, origin: 'manual',
    });
    store.addStopToDay(day.id, stop.id, 1);
  }
  let capturedPlaceSearch: PlacesSearch | undefined;
  const defaultPlaces: PlacesProvider = {
    search: async input => {
      capturedPlaceSearch = input;
      return { data: [place('osm:node:1', 'Scenic View'), place('osm:node:2', 'Closed Cafe')], metadata: providerMetadata };
    },
  };
  let capturedRequest: AiItineraryRequest | undefined;
  const defaultAi: ItinerarySuggestionProvider = {
    suggest: async input => {
      capturedRequest = input;
      return {
        data: { days: [
          { dayNumber: 1, placeIds: input.requiredPlaceIds.length ? input.requiredPlaceIds : [input.candidates[0].placeId] },
          { dayNumber: 2, placeIds: [] },
        ], warnings: [] },
        metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' },
      };
    },
  };
  const server = createServer(createHandler({ tripStore: store, providers: {
    places: options.places ?? defaultPlaces,
    itinerary: options.itinerary ?? defaultAi,
    ...(options.routing ? { routing: options.routing } : {}),
    ...(options.geocoding ? { geocoding: options.geocoding } : {}),
    ...(options.aiLog ? { aiLog: options.aiLog } : {}),
  } }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { origin: 'http://127.0.0.1:' + address.port, tripId: trip.id, dayId: savedDayId, store, captured: () => capturedRequest, capturedPlaceSearch: () => capturedPlaceSearch };
}

test('generates a non-persistent suggestion from real candidates and preserves saved stops', async t => {
  const { origin, tripId, captured } = await startSuggestionApi(t);
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    suggestion: { days: Array<{ placeIds: string[] }>; warnings: string[] };
    candidates: Place[];
    candidateSources: Array<{ provider: string }>;
    suggestionMetadata: { provider: string };
    routeVerification: { status: string; totalDistanceMetres: number; withinDailyMax: boolean | null };
    unresolvedRequiredStops: string[];
  };
  const request = captured();
  assert.ok(request);
  assert.equal(request.trip.preferences.interests[0], 'scenic');
  assert.equal(request.candidates.length, 2);
  const savedStop = request.candidates.find(candidate => candidate.place.name === 'Saved Stop');
  assert.ok(savedStop);
  assert.ok(request.requiredPlaceIds.includes(savedStop.placeId));
  assert.deepEqual(request.lockedStops, [{ placeId: savedStop.placeId, dayNumber: 1, order: 1, minutes: 30 }]);
  assert.ok(request.requiredPlaceIds.includes('osm:node:1'));
  assert.equal(body.candidates.some(candidate => candidate.name === 'Closed Cafe'), false);
  assert.deepEqual(body.unresolvedRequiredStops, []);
  assert.equal(body.candidateSources[0].provider, 'test-places');
  assert.equal(body.suggestionMetadata.provider, 'test-ai');
  assert.equal(body.routeVerification.status, 'not_configured');
  assert.ok(body.suggestion.warnings.some(warning => warning.toLowerCase().includes('route feasibility')));
  assert.equal(body.suggestion.days[0].placeIds.length, 2);
  assert.deepEqual(body.suggestion.days.map(day => day.placeIds.length), [2, 0]);
});

test('reports required stops that could not be matched to a place candidate', async t => {
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: ['Missing Place'],
    includeSavedStop: false,
  });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as { unresolvedRequiredStops: string[]; suggestion: { warnings: string[] } };
  assert.deepEqual(body.unresolvedRequiredStops, ['Missing Place']);
  assert.ok(body.suggestion.warnings.some(warning => warning.includes('Missing Place')));
});

test('warns and requires confirmation when a multi-day suggestion omits an overnight accommodation stop', async t => {
  const accommodation: Place = {
    id: 'osm:hotel:1', name: 'Riverside Motel', category: 'accommodation',
    location: { label: 'Riverside Motel', latitude: -37.82, longitude: 144.92 },
    source: { provider: 'test-places', providerPlaceId: 'hotel:1' },
  };
  const places: PlacesProvider = {
    search: async () => ({ data: [place('osm:node:1', 'Scenic View'), accommodation], metadata: providerMetadata }),
  };
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: providerMetadata,
    }),
  };
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: ['Scenic View'], includeSavedStop: false, places, routing,
  });
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(generated.status, 200);
  const draft = await generated.json() as { draftId: string; suggestion: { warnings: string[] }; candidates: Place[] };
  assert.ok(draft.candidates.some(candidate => candidate.category === 'accommodation'));
  assert.ok(draft.suggestion.warnings.some(warning => warning.includes('No overnight accommodation is scheduled after day 1')));

  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId }),
  });
  assert.equal(applied.status, 409);
  const body = await applied.json() as { confirmationRequired: boolean; warnings: string[] };
  assert.equal(body.confirmationRequired, true);
  assert.ok(body.warnings.some(warning => warning.includes('No overnight accommodation is scheduled after day 1')));
});

test('validates query limits and provider configuration', async t => {
  const { origin, tripId } = await startSuggestionApi(t);
  const invalid = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?radiusMetres=50000', { method: 'POST' });
  assert.equal(invalid.status, 400);
  const method = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary');
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  const missing = createServer(createHandler());
  await new Promise<void>(resolve => missing.listen(0, '127.0.0.1', resolve));
  const address = missing.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/trips/missing/suggest-itinerary', { method: 'POST' });
    assert.equal(response.status, 503);
  } finally {
    await new Promise<void>((resolve, reject) => missing.close(error => error ? reject(error) : resolve()));
  }
});

test('returns 404 for a missing trip and 422 when no candidates exist', async t => {
  const { origin, tripId } = await startSuggestionApi(t, {
    includeSavedStop: false,
    requiredStops: [],
    places: { search: async () => ({ data: [], metadata: providerMetadata }) },
  });
  const missing = await fetch(origin + '/api/trips/not-a-trip/suggest-itinerary', { method: 'POST' });
  assert.equal(missing.status, 404);
  const empty = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(empty.status, 422);
});

test('does not expose upstream errors or accept invalid AI suggestions', async t => {
  const failing = await startSuggestionApi(t, {
    includeSavedStop: false,
    requiredStops: [],
    places: { search: async () => { throw new Error('private upstream detail'); } },
  });
  const upstream = await fetch(failing.origin + '/api/trips/' + failing.tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(upstream.status, 503, 'a status Cloudflare passes through');
  const told = await upstream.text();
  assert.doesNotMatch(told, /private upstream detail|notConfigured/);
  assert.match(told, /places service/);

  const invalidAi = await startSuggestionApi(t, {
    includeSavedStop: false,
    requiredStops: [],
    itinerary: { suggest: async () => ({
      data: { days: [{ dayNumber: 1, placeIds: ['invented-place'] }], warnings: [] },
      metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }) },
  });
  const invalid = await fetch(invalidAi.origin + '/api/trips/' + invalidAi.tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(invalid.status, 503);
  assert.match(await invalid.text(), /AI service/);
});

test('looks up named required stops when they are not in the initial candidate search', async t => {
  const places: PlacesProvider = {
    search: async input => ({
      data: input.query === 'Hidden Falls' ? [place('osm:node:9', 'Hidden Falls')] : [place('osm:node:1', 'Scenic View')],
      metadata: providerMetadata,
    }),
  };
  const { origin, tripId, captured } = await startSuggestionApi(t, {
    requiredStops: ['Hidden Falls'],
    includeSavedStop: false,
    places,
  });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const request = captured();
  assert.ok(request);
  assert.ok(request.requiredPlaceIds.includes('osm:node:9'));
  const body = await response.json() as { unresolvedRequiredStops: string[] };
  assert.deepEqual(body.unresolvedRequiredStops, []);
});

test('adds route estimates and daily driving checks when a routing provider is configured', async t => {
  let calls = 0;
  const routing: RoutingProvider = {
    route: async () => {
      calls++;
      return {
        data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
        metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z', expiresAt: '2026-12-20T00:05:00.000Z' },
      };
    },
  };
  const { origin, tripId } = await startSuggestionApi(t, { routing });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    routeVerification: { status: string; totalDistanceMetres: number; totalDrivingSeconds: number; withinDailyMax: boolean; days: Array<{ segments: Array<{ metadata: { provider: string } }> }> };
    suggestion: { warnings: string[] };
  };
  assert.equal(calls, 3, 'two stops and the drive home');
  assert.equal(body.routeVerification.status, 'complete');
  assert.equal(body.routeVerification.totalDistanceMetres, 3000);
  assert.equal(body.routeVerification.totalDrivingSeconds, 1800);
  assert.equal(body.routeVerification.withinDailyMax, true);
  assert.equal(body.routeVerification.days[0].segments[0].metadata.provider, 'test-router');
  assert.ok(body.suggestion.warnings.some(warning => warning.includes('Opening hours')));
});

test('reports unsupported routing preferences and daily driving limit warnings', async t => {
  const unsupported: RoutingProvider = {
    route: async () => { throw new UnsupportedProviderCapabilityError('Unsupported road surface.'); },
  };
  const unsupportedApi = await startSuggestionApi(t, { routing: unsupported });
  const unsupportedResponse = await fetch(unsupportedApi.origin + '/api/trips/' + unsupportedApi.tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(unsupportedResponse.status, 200);
  const unsupportedBody = await unsupportedResponse.json() as { routeVerification: { status: string }; suggestion: { warnings: string[] } };
  assert.equal(unsupportedBody.routeVerification.status, 'unsupported');
  assert.ok(unsupportedBody.suggestion.warnings.some(warning => warning.includes('routing provider')));

  const overLimit: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 20_000, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const limitedApi = await startSuggestionApi(t, { routing: overLimit, dailyDrivingMaxMinutes: 300 });
  const limitedResponse = await fetch(limitedApi.origin + '/api/trips/' + limitedApi.tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(limitedResponse.status, 200);
  const limitedBody = await limitedResponse.json() as { routeVerification: { withinDailyMax: boolean }; suggestion: { warnings: string[] } };
  assert.equal(limitedBody.routeVerification.withinDailyMax, false);
  assert.ok(limitedBody.suggestion.warnings.some(warning => warning.includes('daily maximum')));
});

test('returns day schedules using routed travel time and configured visit durations', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId } = await startSuggestionApi(t, { routing });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?startTime=08:30&visitDurationMinutes=60', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    daySchedules: {
      status: string;
      days: Array<{ dayNumber: number; schedule: { startTime: string; finishTime: string; totalDrivingMinutes: number; totalStopMinutes: number; stops: Array<{ arrivalTime: string; departureTime: string; visitDurationMinutes: number }> } }>;
      warnings: string[];
    };
  };
  assert.equal(body.daySchedules.status, 'complete');
  assert.deepEqual(body.daySchedules.days.map(day => day.dayNumber), [1, 2]);
  assert.equal(body.daySchedules.days[1].schedule.stops.length, 0);
  const schedule = body.daySchedules.days[0].schedule;
  assert.equal(schedule.startTime, '08:30');
  assert.equal(schedule.finishTime, '10:20');
  assert.equal(schedule.totalDrivingMinutes, 20);
  assert.equal(schedule.totalStopMinutes, 90);
  assert.deepEqual(schedule.stops.map(stop => [stop.arrivalTime, stop.departureTime, stop.visitDurationMinutes]), [
    ['08:40', '09:10', 30],
    ['09:20', '10:20', 60],
  ]);
});


test('uses the photography-specific visit duration when scheduling photography candidates', async t => {
  const photo: Place = {
    id: 'photo:1', name: 'Photo location', category: 'photography',
    location: { label: 'Photo location', latitude: -37.81, longitude: 144.91 },
    source: { provider: 'test-places' },
  };
  const places: PlacesProvider = {
    search: async () => ({ data: [photo], metadata: providerMetadata }),
  };
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: providerMetadata,
    }),
  };
  const { origin, tripId } = await startSuggestionApi(t, { requiredStops: [], includeSavedStop: false, places, routing });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?visitDurationMinutes=45&photographyVisitDurationMinutes=90', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as { daySchedules: { days: Array<{ dayNumber: number; schedule: { stops: Array<{ visitDurationMinutes: number }> } }> } };
  assert.equal(body.daySchedules.days[0].schedule.stops[0].visitDurationMinutes, 90);
});

test('rejects invalid photography visit duration parameters', async t => {
  const { origin, tripId } = await startSuggestionApi(t);
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?photographyVisitDurationMinutes=1441', { method: 'POST' });
  assert.equal(response.status, 400);
});

test('validates AI suggestion schedule start time and default visit duration', async t => {
  const { origin, tripId } = await startSuggestionApi(t);
  const invalidTime = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?startTime=8am', { method: 'POST' });
  assert.equal(invalidTime.status, 400);
  const invalidDuration = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?visitDurationMinutes=1441', { method: 'POST' });
  assert.equal(invalidDuration.status, 400);
});

test('returns an unavailable schedule warning instead of failing when the day runs past midnight', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId } = await startSuggestionApi(t, { routing });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?startTime=23:50', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as { daySchedules: { status: string; days: unknown[]; warnings: string[] } };
  assert.equal(body.daySchedules.status, 'unavailable');
  assert.deepEqual(body.daySchedules.days, []);
  assert.ok(body.daySchedules.warnings.some(warning => warning.includes('extends past midnight')));
});

test('returns opening-hours checks alongside scheduled AI suggestions', async t => {
  const candidate = { ...place('osm:node:1', 'Scenic View'), openingHours: ['Fr 09:00-18:00'] };
  const places: PlacesProvider = {
    search: async () => ({ data: [candidate], metadata: providerMetadata }),
  };
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId } = await startSuggestionApi(t, { places, routing });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    openingHoursChecks: { status: string; checks: Array<{ placeId: string; status: string; reason: string; date?: string }> };
  };
  assert.equal(body.openingHoursChecks.status, 'complete');
  const check = body.openingHoursChecks.checks.find(item => item.placeId === 'osm:node:1');
  assert.ok(check);
  assert.equal(check.status, 'open');
  assert.equal(check.reason, 'within_hours');
  assert.equal(check.date, '2027-03-12');
});

test('applies a verified suggestion, preserves manual stops and stores route legs and schedule times', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, { routing });
  assert.ok(dayId);
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(generated.status, 200);
  const draft = await generated.json() as { draftId: string };
  assert.ok(draft.draftId);

  const beforeRevision = store.listRevisions(tripId)[0]?.revisionNumber ?? 0;
  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId, confirmWarnings: true }),
  });
  assert.equal(applied.status, 200);
  const body = await applied.json() as { snapshot: { days: Array<{ day: { dayNumber: number }; stops: Array<{ stop: { origin: string; durationMinutes: number }; association: { plannedArrival?: string; plannedDeparture?: string } }>; routeLegs: unknown[] }> } };
  const day = body.snapshot.days.find(item => item.day.dayNumber === 1);
  assert.ok(day);
  assert.equal(day.stops.length, 2);
  assert.equal(day.stops[0].stop.origin, 'manual');
  assert.equal(day.stops[0].association.plannedArrival, '09:10');
  assert.equal(day.stops[1].stop.origin, 'generated');
  assert.equal(day.stops[1].stop.durationMinutes, 45);
  assert.equal(day.stops[1].association.plannedArrival, '09:50');
  assert.equal(day.routeLegs.length, 2);
  assert.deepEqual(store.listDayStops(dayId).map(item => item.stop.name), ['Saved Stop', 'Scenic View']);
  assert.equal(store.listRevisions(tripId)[0]?.revisionNumber, beforeRevision + 1);
});

test('rejects stale suggestion drafts after the trip is edited', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, { routing });
  assert.ok(dayId);
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  const draft = await generated.json() as { draftId: string };
  const saved = store.listDayStops(dayId)[0].stop;
  store.updateStop({ ...saved, name: 'Changed after generation' });
  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId }),
  });
  assert.equal(applied.status, 409);
  assert.equal(store.listDayStops(dayId).length, 1);
  assert.equal(store.listDayStops(dayId)[0].stop.name, 'Changed after generation');
});

test('requires explicit confirmation before applying a suggestion over the daily driving maximum', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 100_000, durationSeconds: 20_000, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, { routing });
  assert.ok(dayId);
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  const draft = await generated.json() as { draftId: string; routeVerification: { withinDailyMax: boolean } };
  assert.equal(draft.routeVerification.withinDailyMax, false);
  const request = (confirmWarnings: boolean) => fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId, ...(confirmWarnings ? { confirmWarnings: true } : {}) }),
  });
  const unconfirmed = await request(false);
  assert.equal(unconfirmed.status, 409);
  assert.equal((await unconfirmed.json() as { confirmationRequired: boolean }).confirmationRequired, true);
  const confirmed = await request(true);
  assert.equal(confirmed.status, 200);
  assert.equal(store.listDayStops(dayId).length, 2);
});

test('does not apply a suggestion until route estimates and day schedules are complete', async t => {
  const { origin, tripId, dayId, store } = await startSuggestionApi(t);
  assert.ok(dayId);
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(generated.status, 200);
  const draft = await generated.json() as { draftId: string; routeVerification: { status: string }; daySchedules: { status: string } };
  assert.equal(draft.routeVerification.status, 'not_configured');
  assert.equal(draft.daySchedules.status, 'unavailable');
  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId }),
  });
  assert.equal(applied.status, 422);
  assert.equal(store.listDayStops(dayId).length, 1);
});

test('searches default attraction and meal categories when no trip interests are selected', async t => {
  const { origin, tripId, capturedPlaceSearch } = await startSuggestionApi(t, { interests: [], includeSavedStop: false });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const search = capturedPlaceSearch();
  assert.ok(search);
  assert.deepEqual(search.interests, []);
  assert.ok(search.categories?.includes('attraction'));
  assert.ok(search.categories?.includes('lunch'));
});

test('requires confirmation before applying a schedule that misses a meal window or driving target', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 120_000, durationSeconds: 4 * 60 * 60, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const { origin, tripId, store } = await startSuggestionApi(t, { routing, includeSavedStop: false });
  const generated = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(generated.status, 200);
  const draft = await generated.json() as { draftId: string; daySchedules: { warnings: string[] } };
  assert.ok(draft.daySchedules.warnings.some(warning => warning.includes('No lunch stop was included')));
  assert.ok(draft.daySchedules.warnings.some(warning => warning.includes('exceeds the daily driving target')));

  const request = (confirmWarnings: boolean) => fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draftId: draft.draftId, ...(confirmWarnings ? { confirmWarnings: true } : {}) }),
  });
  const unconfirmed = await request(false);
  assert.equal(unconfirmed.status, 409);
  const warningBody = await unconfirmed.json() as { confirmationRequired: boolean; warnings: string[] };
  assert.equal(warningBody.confirmationRequired, true);
  assert.ok(warningBody.warnings.some(warning => warning.includes('No lunch stop was included')));
  assert.ok(warningBody.warnings.some(warning => warning.includes('exceeds the daily driving target')));
  assert.equal(store.listDays(tripId).length, 0);

  const confirmed = await request(true);
  assert.equal(confirmed.status, 200);
  const appliedDays = store.listDays(tripId);
  assert.deepEqual(appliedDays.map(day => day.dayNumber), [1, 2]);
  assert.equal(store.listDayStops(appliedDays[1].id).length, 0);
});


test('requests accommodation candidates for multi-day trips even when interests are selected', async t => {
  const { origin, tripId, capturedPlaceSearch } = await startSuggestionApi(t, { interests: ['scenic'], includeSavedStop: false });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const search = capturedPlaceSearch();
  assert.ok(search);
  assert.ok(search.categories?.includes('accommodation'));
  assert.ok(search.categories?.includes('lunch'));
  assert.deepEqual(search.interests, ['scenic']);
  const body = await response.json() as { suggestion: { warnings: string[] } };
  assert.ok(body.suggestion.warnings.some(warning => warning.includes('No accommodation candidates were found')));
});

test('redoes one day: its untouched AI stops are replaced, hand-made stops stay in order and other days are left alone', async t => {
  const routing: RoutingProvider = {
    route: async () => ({
      data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' },
      metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }),
  };
  const requests: AiItineraryRequest[] = [];
  const itinerary: ItinerarySuggestionProvider = {
    suggest: async input => {
      requests.push(input);
      const kept = (day: number) => input.lockedStops.filter(stop => stop.dayNumber === day).map(stop => stop.placeId);
      const days = input.flexibleDay
        // A new place before the kept one, and nothing on day 2: the server puts day 2 back as saved.
        ? [{ dayNumber: 1, placeIds: ['osm:node:3', ...kept(1)] }, { dayNumber: 2, placeIds: [] }]
        : [{ dayNumber: 1, placeIds: [...kept(1), 'osm:node:1'] }, { dayNumber: 2, placeIds: kept(2) }];
      return { data: { days, warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } };
    },
  };
  const places: PlacesProvider = { search: async () => ({ data: [place('osm:node:1', 'Scenic View'), place('osm:node:3', 'Third Place')], metadata: providerMetadata }) };
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, { routing, itinerary, places, requiredStops: [] });
  assert.ok(dayId);
  const day2 = store.createDay(tripId, { dayNumber: 2, notes: '' });
  store.addStopToDay(day2.id, store.createStop({ name: 'Day Two Stop', category: 'attraction', location: { label: 'Two', latitude: -37.83, longitude: 144.93 }, durationMinutes: 30, origin: 'manual' }).id, 1);
  const run = async (query: string) => {
    const response = await fetch(origin + "/api/trips/" + tripId + "/suggest-itinerary" + query, { method: "POST" });
    const draft = await response.json() as { draftId: string };
    assert.equal(response.status, 200, JSON.stringify(draft));
    const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId: draft.draftId, confirmWarnings: true }) });
    assert.equal(applied.status, 200, await applied.clone().text());
  };
  await run('');
  assert.deepEqual(store.listDayStops(dayId).map(item => item.stop.name), ['Saved Stop', 'Scenic View']);
  const aiStop = store.listDayStops(dayId)[1].stop;

  await run('?redoDay=1');
  const redo = requests[1];
  assert.equal(redo.flexibleDay, 1);
  assert.ok(!redo.lockedStops.some(stop => stop.placeId === 'osm:node:1'), 'the AI stop on day 1 is up for replacing');
  assert.equal(redo.lockedStops.filter(stop => stop.dayNumber === 2).length, 1);
  assert.deepEqual(store.listDayStops(dayId).map(item => item.stop.name), ['Third Place', 'Saved Stop']);
  assert.equal(store.getStop(aiStop.id), undefined, 'the replaced stop is gone');
  assert.deepEqual(store.listDayStops(day2.id).map(item => item.stop.name), ['Day Two Stop'], 'day 2 is untouched');

  const bad = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?redoDay=9', { method: 'POST' });
  assert.equal(bad.status, 400, 'only a saved day can be redone');
});

test('passes the traveller’s request, extra search spots and the day count to the AI', async t => {
  const { origin, tripId, captured, capturedPlaceSearch } = await startSuggestionApi(t);
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '  plan my lunch and dinner for each day ', near: [{ latitude: -38.15, longitude: 144.36 }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(captured()?.request, 'plan my lunch and dinner for each day');
  assert.ok(capturedPlaceSearch()?.categories?.includes('dinner'));
  for (const body of [{ prompt: 'x'.repeat(501) }, { prompt: 'ok', extra: 1 }, { near: [{ latitude: 91, longitude: 0 }] }, []]) {
    const bad = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(bad.status, 400, JSON.stringify(body));
  }
});

test('a trip brief turns one sentence into a name, destination and number of days', async t => {
  let asked = '';
  const { origin } = await startSuggestionApi(t, { itinerary: {
    suggest: async () => { throw new Error('not used'); },
    brief: async prompt => { asked = prompt; return { name: 'Geelong weekend', destination: 'Geelong, Victoria', days: 2, returnToStart: true }; },
  } });
  const post = (body: unknown) => fetch(origin + '/api/ai/trip-brief', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ok = await post({ prompt: '2 day road trip from home to Geelong and back to home' });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json() as { brief: unknown }).brief, { name: 'Geelong weekend', destination: 'Geelong, Victoria', days: 2, returnToStart: true });
  assert.equal(asked, '2 day road trip from home to Geelong and back to home');
  assert.equal((await post({ prompt: ' ' })).status, 400);
  assert.equal((await post({ prompt: 'a', near: [] })).status, 400);
});

const bendigo = { label: 'Bendigo, City of Greater Bendigo, Victoria, Australia', latitude: -36.7588, longitude: 144.2826, providerPlaceId: 'relation:1' };
/** An undated trip from Ballarat, with places found wherever they are looked for. */
async function startBallaratTrip(t: { after(fn: () => void | Promise<void>): void }, brief: ItinerarySuggestionProvider['brief'], geocoding: GeocodingProvider, pick?: (input: AiItineraryRequest) => string[]) {
  const searches: PlacesSearch[] = [];
  let asked: AiItineraryRequest | undefined;
  const api = await startSuggestionApi(t, {
    geocoding,
    places: { search: async input => {
      searches.push(input);
      const n = searches.length;
      const at = (kind: Place['category'], i: number): Place => ({ ...place(`${kind}:${n}:${i}`, `${kind} ${n}.${i}`), category: kind, location: { label: kind, ...input.near! } });
      return { data: [...Array.from({ length: 30 }, (_, i) => at('lunch', i)), at('photography', 0)], metadata: providerMetadata };
    } },
    routing: { route: async (from, to) => ({
      data: { distanceMetres: Math.round(straightLineMetres(from, to)), durationSeconds: 1200, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: providerMetadata,
    }) },
    itinerary: { brief, suggest: async input => {
      asked = input;
      return { data: { days: [{ dayNumber: 1, placeIds: pick ? pick(input) : input.requiredPlaceIds.length ? input.requiredPlaceIds : [input.candidates[0].placeId] }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } };
    } },
  });
  const parsed = parseTripCreate({ name: 'Bendigo Day Trip', startLocation: { label: 'Ballarat', latitude: -37.5623, longitude: 143.8605 } });
  if (!parsed.ok) throw new Error('Test trip input was invalid.');
  const trip = api.store.create(parsed.value);
  const ask = async (prompt: string) => (await fetch(api.origin + '/api/trips/' + trip.id + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) }));
  return { ...api, tripId: trip.id, ask, searches, asked: () => asked };
}
const briefFor = (visit: string[], kinds: string[] = []) => async () => ({ name: 'Trip', destination: visit[0] ?? '', days: 1, returnToStart: true, start: '', roads: 'any', visit, kinds }) as never;

test('a plan goes to the place named in the request, looks along two ways there, and drives home', async t => {
  const { ask, searches, asked, store, tripId, origin } = await startBallaratTrip(t, briefFor(['Bendigo'], ['photography']), { search: async () => ({ data: [bendigo], metadata: providerMetadata }) });
  const response = await ask('I want to do a day trip to Bendigo to visit family. I want to take a different route back. For stops, find places that would be nice to photograph');
  assert.equal(response.status, 200);
  const draft = await response.json() as { draftId: string; routeVerification: { days: Array<{ segments: Array<{ from: { label: string }; to: { label: string; latitude: number } }> }> } };
  const id = 'geocoded:relation:1';
  assert.deepEqual(asked()?.requiredPlaceIds, [id], 'the draft is refused unless it goes there');
  assert.deepEqual(asked()?.destinations, [id]);
  assert.equal(asked()?.candidates.find(c => c.placeId === id)?.place.name, 'Bendigo');
  assert.deepEqual([...new Set(asked()?.candidates.map(c => c.area))].sort(), ['destination', 'start', 'way 1', 'way 2']);
  assert.equal(asked()?.candidates.filter(c => c.place.category === 'photography').length, 4, 'restaurants never crowd out the photo spots');
  assert.deepEqual(searches[0].categories, ['photography', 'scenic_lookout', 'lunch', 'dinner']);
  const [, , east, west] = searches.map(s => s.near!);
  assert.ok(east.longitude > 144.2 && west.longitude < 144, 'one way each side of the straight line');
  const drives = draft.routeVerification.days[0].segments;
  assert.equal(drives.at(-1)!.to.label, 'Ballarat');
  assert.ok(drives.some(s => s.to.latitude === bendigo.latitude));
  assert.ok(drives.length > 2, 'photo spots were asked for, so some are added though the AI gave none');

  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId: draft.draftId, confirmWarnings: true }) });
  assert.equal(applied.status, 200);
  assert.equal(store.listDayStops(store.listDays(tripId)[0].id).filter(item => item.stop.name === 'Bendigo').length, 1);
  assert.equal((await ask('More photo spots around Bendigo')).status, 200);
  assert.equal(asked()?.destinations, undefined, 'a place the trip already goes to is not added twice');
});

test('asked to head north with no place named, ideas go north, spread along the way', async t => {
  const briefNorth = async () => ({ ...await briefFor(['Ballarat'])() as object, destination: '', heading: 'north' }) as never;
  // Named in the request, but only as where the trip starts: the middle of town, 3 km from home.
  const town: GeocodingProvider = { search: async () => ({ data: [{ label: 'Ballarat', latitude: -37.59, longitude: 143.86, providerPlaceId: 'b' }], metadata: providerMetadata }) };
  const api = await startBallaratTrip(t, briefNorth, town);
  assert.equal((await api.ask('I want to head north from Ballarat')).status, 200);
  const out = api.searches.map(search => Math.round((search.near!.latitude + 37.5623) * 111.195));
  assert.deepEqual(out, [27, 54, 81], 'nothing is looked for around the start');
  assert.ok(api.searches.every(search => Math.abs(search.near!.longitude - 143.8605) < 0.001));
  assert.deepEqual(api.asked()?.heading, { direction: 'north', aboutKm: 81 });
  assert.equal(api.asked()?.destinations, undefined);

  // More days go further.
  for (const dayNumber of [1, 2, 3]) api.store.createDay(api.tripId, { dayNumber, notes: '' });
  await api.ask('north');
  assert.equal(api.asked()?.heading?.aboutKm, 242);

  // A trip that already goes north is followed along its own roads.
  const saved = await startBallaratTrip(t, briefNorth, town);
  const day = saved.store.createDay(saved.tripId, { dayNumber: 1, notes: '' });
  saved.store.addStopToDay(day.id, saved.store.createStop({ name: 'Bendigo', category: 'attraction', location: bendigo, durationMinutes: 45, origin: 'manual' }).id, 1);
  await saved.ask('more to the north');
  assert.equal(saved.asked()?.heading, undefined);

  // One that ends somewhere else has its own way to go.
  const oneWay = await startBallaratTrip(t, briefNorth, town);
  const parsed = parseTripCreate({ name: 'One way', startLocation: { label: 'Ballarat', latitude: -37.5623, longitude: 143.8605 }, endLocation: bendigo });
  if (!parsed.ok) throw new Error('Test trip input was invalid.');
  const { id } = oneWay.store.create(parsed.value);
  await fetch(oneWay.origin + '/api/trips/' + id + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"north"}' });
  assert.ok(oneWay.asked());
  assert.equal(oneWay.asked()?.heading, undefined);
});

test('a driving time in the request sets how far north ideas are looked for, by the real road, and one stays far out', async t => {
  const start = async (driving: object, seconds: number | Error, pick?: (input: AiItineraryRequest) => string[]) => {
    const api = await startSuggestionApi(t, {
      requiredStops: [], includeSavedStop: false,
      places: { search: async ({ near }) => ({ data: [0, 1].map(i => { const n = near!.latitude.toFixed(3) + ':' + i; return { ...place(n, 'Spot ' + n), location: { label: n, latitude: near!.latitude, longitude: near!.longitude + i * 0.05 } }; }), metadata: providerMetadata }) },
      routing: { route: async (from, to) => {
        if (seconds instanceof Error) throw seconds;
        const km = straightLineMetres(from, to) / 1000;
        return { data: { distanceMetres: Math.round(km * 1000), durationSeconds: Math.round(km * seconds), provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: providerMetadata };
      } },
      itinerary: { brief: async () => ({ ...await briefFor([])() as object, heading: 'north', driving }) as never, suggest: async input => { asked = input; return { data: { days: [{ dayNumber: 1, placeIds: pick ? pick(input) : [input.candidates[0].placeId] }], warnings: [] }, metadata: providerMetadata }; } },
    });
    let asked: AiItineraryRequest | undefined;
    const parsed = parseTripCreate({ name: 'North', startLocation: { label: 'Ballarat', latitude: -37.5623, longitude: 143.8605 } });
    if (!parsed.ok) throw new Error('Test trip input was invalid.');
    const { id } = api.store.create(parsed.value);
    const response = await fetch(api.origin + '/api/trips/' + id + '/suggest-itinerary?as=ideas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"3 hours north"}' });
    assert.equal(response.status, 200);
    const body = await response.json() as { ideas: Array<{ place: Place }>; warnings: string[] };
    return { km: asked!.heading!.aboutKm, furthest: Math.max(...body.ideas.map(idea => (idea.place.location.latitude + 37.5623) * 111.195)), warnings: body.warnings.join(' ') };
  };
  // 54 km an hour in a straight line is the guess, and this router's roads are a quarter faster.
  const out = await start({ minutes: 180, per: 'out' }, 53.5);
  assert.ok(Math.abs(out.km - 202) <= 2, String(out.km));
  assert.ok(out.furthest > out.km / 2, 'the AI picked only the nearest place, so a far one is added: ' + out.furthest);
  assert.match(out.warnings, /exceeds the configured daily maximum/, 'six hours there and back is said to be long, not cut short');
  assert.equal((await start({ minutes: 180, per: 'out' }, new Error('down'))).km, 162, 'without a router the guess stands');
  assert.equal((await start({ minutes: 180, per: 'trip' }, new Error('down'))).km, 81);
  assert.equal((await start({ minutes: 240, per: 'day' }, new Error('down'))).km, 108);
  assert.equal((await start({ minutes: 180, per: 'out' }, 1)).km, 243, 'a road that seems impossibly fast is not believed');
});

test('the AI’s own places the wrong way are not shown, and it is told why and asked again', async t => {
  const asks: AiPlaceIdeasRequest[] = [];
  const spots: Record<string, number> = { 'In Town': -37.81, South: -38.2, Near: -37.5, Far: -37.2 };
  const logged: AiLogEntry[] = [];
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [], includeSavedStop: false, places: down, aiLog: async entry => { logged.push(entry); },
    geocoding: geocoder(Object.fromEntries(Object.entries(spots).map(([name, latitude]) => [name, found(name, latitude)]))),
    itinerary: {
      brief: async () => ({ ...await briefFor([])() as object, heading: 'north' }) as never,
      ideas: async input => { asks.push(input); return (asks.length === 1 ? ['In Town', 'South'] : ['Near', 'Far', 'South']).map(name => ({ name, town: '', category: 'attraction' as const })); },
      suggest: async input => ({ data: { days: [{ dayNumber: 1, placeIds: input.candidates.map(item => item.placeId) }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata }),
    },
  });
  const events = await askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary?as=ideas', { prompt: 'head north' });
  assert.deepEqual(events.slice(0, -1).map(event => event.idea.place.name).sort(), ['Far', 'Near']);
  assert.deepEqual(events.at(-1).ideas.map((idea: any) => idea.place.name).sort(), ['Far', 'Near']);
  assert.equal(asks.length, 2);
  assert.equal(asks[0].heading?.direction, 'north');
  assert.deepEqual(asks[1].unsuitable?.map(item => item.name), ['In Town', 'South']);
  assert.match(JSON.stringify(logged), /South[^}]*not in the direction you asked for/);
});

test('a round trip comes back a different way without being asked to', async t => {
  type Ideas = { ideas: Array<{ dayNumber: number; place: { location: { longitude: number } } }>; days: Array<{ dayNumber: number; stops: Array<{ stopId?: string; idea?: number }> }> };
  const start = async (brief: object = {}, geocoding: GeocodingProvider = { search: async () => ({ data: [], metadata: providerMetadata }) }) =>
    startBallaratTrip(t, async () => ({ ...await briefFor([])() as object, ...brief }) as never, geocoding, input => input.requiredPlaceIds.length ? input.requiredPlaceIds : [input.candidates.find(item => item.area === 'way 2' && item.place.category === 'photography')!.placeId]);
  const ideas = async (api: Awaited<ReturnType<typeof start>>, prompt = '') => {
    const response = await fetch(api.origin + '/api/trips/' + api.tripId + '/suggest-itinerary?as=ideas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prompt ? { prompt } : {}) });
    return { status: response.status, body: await response.json() as Ideas };
  };
  const addBendigo = (api: Awaited<ReturnType<typeof start>>) => {
    const day = api.store.createDay(api.tripId, { dayNumber: 1, notes: '' });
    const stop = api.store.createStop({ name: 'Bendigo', category: 'attraction', location: bendigo, durationMinutes: 45, origin: 'manual' });
    api.store.addStopToDay(day.id, stop.id, 1);
  };
  // One day, with the place it goes to saved as its only stop.
  const day = await start();
  addBendigo(day);
  const { body } = await ideas(day);
  assert.deepEqual(day.asked()?.turnsBackAt, { label: 'Bendigo' });
  const stops = body.days[0].stops, turn = stops.findIndex(stop => stop.stopId);
  const sides = (list: typeof stops) => list.map(stop => body.ideas[stop.idea!].place.location.longitude > 144);
  assert.ok(sides(stops.slice(0, turn)).includes(true) && sides(stops.slice(turn + 1)).includes(false), 'out on one side, back on the other: ' + JSON.stringify(stops));

  // Several days, with a night there.
  const nights = await start();
  nights.store.createDay(nights.tripId, { dayNumber: 1, notes: '', endLocation: bendigo });
  nights.store.createDay(nights.tripId, { dayNumber: 2, notes: '', startLocation: bendigo });
  const away = (await ideas(nights)).body;
  assert.deepEqual(nights.asked()?.turnsBackAt, { label: bendigo.label, afterDay: 1 });
  assert.ok(away.ideas.some(idea => idea.dayNumber === 1 && idea.place.location.longitude > 144.2));
  assert.ok(away.ideas.some(idea => idea.dayNumber === 2 && idea.place.location.longitude < 144));

  // Not when the request says otherwise, or is only about a meal.
  for (const brief of [{ sameWayBack: true }, { kinds: ['lunch'] }]) {
    const other = await start(brief);
    addBendigo(other);
    await ideas(other, 'something else');
    assert.equal(other.asked()?.turnsBackAt, undefined, JSON.stringify(brief));
  }
  // A place named on the way is not where the trip turns back.
  const maldon = { label: 'Maldon, Victoria', latitude: -36.99, longitude: 144.07, providerPlaceId: 'relation:2' };
  const via = await start({ visit: ['Maldon'] }, { search: async () => ({ data: [maldon], metadata: providerMetadata }) });
  addBendigo(via);
  await ideas(via, 'stop in Maldon');
  assert.deepEqual(via.asked()?.turnsBackAt, { label: 'Bendigo' });
});

test('a plan says so when a place in the request can’t be found, or the request can’t be read', async t => {
  const warnings = async (response: Response) => { assert.equal(response.status, 200); return (await response.json() as { suggestion: { warnings: string[] } }).suggestion.warnings.join(' '); };
  const lost = await startBallaratTrip(t, briefFor(['Nowhere']), { search: async () => ({ data: [], metadata: providerMetadata }) });
  assert.match(await warnings(await lost.ask('Go to Nowhere')), /Couldn’t find Nowhere on the map/);
  const down = await startBallaratTrip(t, briefFor(['Bendigo']), { search: async () => { throw new Error('down'); } });
  assert.match(await warnings(await down.ask('Go to Bendigo')), /Couldn’t find Bendigo on the map/);
  const unread = await startBallaratTrip(t, async () => { throw new Error('bad answer'); }, { search: async () => ({ data: [bendigo], metadata: providerMetadata }) });
  assert.match(await warnings(await unread.ask('Go to Bendigo')), /couldn’t pick out the places/);
});

test('a stop can be taken out of a draft, which is worked out again, and the day keeps its start time', async t => {
  const { ask, origin, tripId, store } = await startBallaratTrip(t, async () => ({ ...await briefFor(['Bendigo'], ['photography'])() as object, differentWayBack: true, stayMinutes: 150, startTime: '07:30' }) as never, { search: async () => ({ data: [bendigo], metadata: providerMetadata }) });
  type Draft = { draftId: string; suggestion: { days: Array<{ placeIds: string[] }> }; daySchedules: { days: Array<{ schedule: { startTime: string; stops: Array<{ stopId: string; arrivalTime: string; visitDurationMinutes: number }> } }> } };
  const draft = await (await ask('Bendigo and back a different way, leaving at 7:30')).json() as Draft;
  const planned = draft.suggestion.days[0].placeIds;
  assert.equal(planned.length, 3, 'a stop each way is added when the AI gives none: ' + planned.join());
  assert.equal(planned[1], 'geocoded:relation:1');
  assert.deepEqual([draft.daySchedules.days[0].schedule.startTime, draft.daySchedules.days[0].schedule.stops[1].visitDurationMinutes], ['07:30', 150]);

  const post = (path: string, body: unknown) => fetch(origin + '/api/trips/' + tripId + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const remove = (draftId: string, placeId: string) => post('/suggest-itinerary/remove-stop', { draftId, placeId });
  assert.equal((await remove(draft.draftId, 'nothing')).status, 422);
  const next = await (await remove(draft.draftId, planned[0])).json() as Draft;
  assert.deepEqual(next.suggestion.days[0].placeIds, planned.slice(1));
  assert.equal(next.daySchedules.days[0].schedule.stops[0].arrivalTime, '07:50', 'times move up');
  assert.equal((await remove(draft.draftId, planned[1])).status, 410, 'the earlier draft is gone');
  const one = await (await remove(next.draftId, planned[2])).json() as Draft;
  assert.equal((await remove(one.draftId, planned[1])).status, 422, 'a draft keeps one stop');

  assert.equal((await post('/apply-suggestion', { draftId: one.draftId, confirmWarnings: true })).status, 200);
  const [day] = store.listDays(tripId);
  assert.equal(day.startTime, '07:30');
  assert.equal(store.listDayStops(day.id)[0].association.plannedArrival, '07:50');
  const patch = (startTime: unknown) => fetch(origin + '/api/trips/' + tripId + '/days/' + day.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ startTime }) });
  assert.equal((await patch('25:00')).status, 400);
  assert.equal(((await (await patch('10:15')).json()) as { day: { startTime: string } }).day.startTime, '10:15');
  assert.deepEqual([store.listDayStops(day.id)[0].association.plannedArrival, store.listDayStops(day.id)[0].association.plannedDeparture], ['10:35', '13:05'], 'exports follow the new start');
  assert.equal((await patch('23:50')).status, 200);
  assert.equal(store.listDayStops(day.id)[0].association.plannedArrival, undefined, 'no time is given past midnight');
});

test('stops asked for on the way back from a stop already on the trip are looked for along that drive', async t => {
  let asked: string[] = [];
  const back = async () => ({ ...await briefFor(['Bendigo'], ['scenic_lookout'])() as object, where: 'back' }) as never;
  const { origin, tripId, store, searches, ask } = await startBallaratTrip(t, back, { search: async () => ({ data: [bendigo], metadata: providerMetadata }) }, input => {
    asked = input.candidates.map(candidate => candidate.placeId);
    return [];
  });
  const day = store.createDay(tripId, { dayNumber: 1, notes: '' });
  for (const [name, latitude, longitude] of [['Lal Lal Falls', -37.65, 144.03], ['Bendigo', -36.7588, 144.2826]] as const) {
    const stop = store.createStop({ name, category: 'attraction', location: { label: name, latitude, longitude }, durationMinutes: 15, origin: 'manual' });
    store.addStopToDay(day.id, stop.id, store.listDayStops(day.id).length + 1);
  }
  const response = await ask('add scenic stops on the way back from Bendigo');
  assert.equal(response.status, 200);
  const draft = await response.json() as { draftId: string; candidates: Place[]; suggestion: { days: Array<{ placeIds: string[] }>; warnings: string[] } };
  assert.equal(searches.length, 3, 'one search for every 35 km of the 97 km home');
  assert.ok(searches.every(search => !search.categories?.includes('lunch') && search.near!.latitude < -36.8 && search.near!.latitude > -37.5));
  assert.ok(asked.length > 2);
  const names = draft.suggestion.days[0].placeIds.map(id => draft.candidates.find(place => place.id === id)!.name);
  assert.deepEqual(names.slice(0, 2), ['Lal Lal Falls', 'Bendigo']);
  assert.ok(names.length > 2, 'stops are added even though the AI gave none');
  const applied = await fetch(origin + '/api/trips/' + tripId + '/apply-suggestion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draftId: draft.draftId, confirmWarnings: true }) });
  assert.equal(applied.status, 200);
  assert.deepEqual(store.listDayStops(day.id).map(item => item.stop.name), names);
});

test('a draft that adds nothing says so', async t => {
  const { ask, store, tripId } = await startBallaratTrip(t, briefFor([]), { search: async () => ({ data: [], metadata: providerMetadata }) }, () => []);
  const day = store.createDay(tripId, { dayNumber: 1, notes: '' });
  const stop = store.createStop({ name: 'Falls', category: 'attraction', location: { label: 'Falls', latitude: -37.65, longitude: 144.03 }, durationMinutes: 15, origin: 'manual' });
  store.addStopToDay(day.id, stop.id, 1);
  const draft = await (await ask('Keep each day under 3 hours of driving')).json() as { suggestion: { warnings: string[] } };
  assert.match(draft.suggestion.warnings[0], /adds nothing/);
});

test('places the AI knows itself are looked up on the map before they can be used', async t => {
  let asked: AiItineraryRequest | undefined;
  const queries: string[] = [];
  const at = (label: string, latitude: number, id: string) => ({ label, latitude, longitude: 144.9, providerPlaceId: id });
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [],
    geocoding: { search: async ({ query }) => {
      queries.push(query);
      return { data: query.startsWith('Hidden Falls') ? [at('Hidden Falls, Track Road', -37.8, 'way:7')] : query.startsWith('Far Away') ? [at('Far Away, Queensland', -20, 'way:8')] : [], metadata: providerMetadata };
    } },
    itinerary: {
      ideas: async () => [{ name: 'Hidden Falls', town: 'Example, Victoria', category: 'scenic_lookout' }, { name: 'Far Away', town: '', category: 'attraction' }, { name: 'Made Up', town: '', category: 'attraction' }],
      suggest: async input => { asked = input; return { data: { days: [{ dayNumber: 1, placeIds: [...input.requiredPlaceIds, 'geocoded:way:7'] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } }; },
    },
  });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  const draft = await response.json() as { suggestion: { days: Array<{ placeIds: string[] }>; warnings: string[] } };
  assert.deepEqual(queries, ['Hidden Falls, Example, Victoria', 'Far Away', 'Made Up']);
  const own = asked!.candidates.filter(candidate => candidate.yourIdea);
  assert.deepEqual(own.map(candidate => [candidate.place.name, candidate.place.location.latitude]), [['Hidden Falls', -37.8]]);
  assert.ok(draft.suggestion.days[0].placeIds.includes('geocoded:way:7'));
  assert.ok(draft.suggestion.warnings.some(warning => warning.includes('Far Away, Made Up')), 'the ones not found are named');
});

test('restaurants still come when the places service cannot count a town’s places to eat', async t => {
  const searches: Array<boolean | undefined> = [];
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [],
    places: { search: async input => {
      searches.push(input.foodTowns);
      if (input.foodTowns) throw new Error('Query timed out');
      return { data: [place('osm:node:1', 'Scenic View')], metadata: providerMetadata };
    } },
  });
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(response.status, 200);
  assert.ok(searches.includes(true) && searches.includes(undefined));
});

test('the AI sets how long to stay, and a change to a saved stop is shown, can be refused, and is saved on apply', async t => {
  const routing: RoutingProvider = { route: async () => ({
    data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: providerMetadata,
  }) };
  let asked: AiItineraryRequest | undefined;
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, { routing, requiredStops: [], itinerary: { suggest: async input => {
    asked = input;
    const saved = input.lockedStops[0].placeId;
    return { data: { days: [{ dayNumber: 1, placeIds: [saved, 'osm:node:1'], stayMinutes: { [saved]: 90, 'osm:node:1': 20, 'osm:node:2': 'ages' } }, { dayNumber: 2, placeIds: [] }], warnings: [] } as never, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } };
  } } });
  const post = (path: string, body: unknown) => fetch(origin + '/api/trips/' + tripId + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  type Draft = { draftId: string; changedFrom: Record<string, number>; daySchedules: { days: Array<{ schedule: { stops: Array<{ visitDurationMinutes: number }> } }> } };
  const lengths = (draft: Draft) => draft.daySchedules.days[0].schedule.stops.map(stop => stop.visitDurationMinutes);
  const draft = await (await post('/suggest-itinerary', {})).json() as Draft;
  const saved = asked!.lockedStops[0];
  assert.equal(saved.minutes, 30, 'the AI is told the length now');
  assert.deepEqual(lengths(draft), [90, 20]);
  assert.deepEqual(draft.changedFrom, { [saved.placeId]: 30 });

  const kept = await (await post('/suggest-itinerary/remove-stop', { draftId: draft.draftId, placeId: saved.placeId })).json() as Draft;
  assert.deepEqual(lengths(kept), [30, 20]);
  assert.deepEqual(kept.changedFrom, {});
  assert.equal((await post('/suggest-itinerary/remove-stop', { draftId: kept.draftId, placeId: saved.placeId })).status, 422);

  const again = await (await post('/suggest-itinerary', {})).json() as Draft;
  assert.equal((await post('/apply-suggestion', { draftId: again.draftId, confirmWarnings: true })).status, 200);
  assert.deepEqual(store.listDayStops(dayId!).map(item => item.stop.durationMinutes), [90, 20]);
});

test('stops in a draft can be moved, and one can be asked for along a drive', async t => {
  const { ask, origin, tripId, store } = await startBallaratTrip(t, briefFor(['Bendigo'], ['photography']), { search: async () => ({ data: [bendigo], metadata: providerMetadata }) });
  type Draft = { draftId: string; error?: string; suggestion: { days: Array<{ placeIds: string[] }> }; savedPlaceIds: string[] };
  const post = (path: string, body: unknown) => fetch(origin + '/api/trips/' + tripId + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const change = async (what: string, body: unknown) => { const response = await post('/suggest-itinerary/' + what, body); return { status: response.status, draft: await response.json() as Draft }; };
  const first = await (await ask('Bendigo, with places to photograph')).json() as Draft;
  const planned = first.suggestion.days[0].placeIds;
  assert.ok(planned.length >= 2);

  assert.equal((await change('move-stop', { draftId: first.draftId, placeId: planned[0], dayNumber: 1, position: planned.length + 1 })).status, 422);
  assert.equal((await change('move-stop', { draftId: first.draftId, placeId: planned[0], dayNumber: 2, position: 1 })).status, 422);
  const moved = (await change('move-stop', { draftId: first.draftId, placeId: planned[0], dayNumber: 1, position: 2 })).draft;
  assert.deepEqual(moved.suggestion.days[0].placeIds, [planned[1], planned[0], ...planned.slice(2)]);
  assert.equal((await change('add-stop', { draftId: moved.draftId, dayNumber: 1, beforePlaceId: 'nothing' })).status, 422);

  // Taken out, it isn't offered again for the same drive.
  const { draft: smaller } = await change('remove-stop', { draftId: moved.draftId, placeId: planned[0] });
  const [before] = smaller.suggestion.days[0].placeIds;
  const added = await change('add-stop', { draftId: smaller.draftId, dayNumber: 1, beforePlaceId: before });
  assert.equal(added.status, 200, added.draft.error);
  const ids = added.draft.suggestion.days[0].placeIds;
  assert.equal(ids.length, planned.length);
  assert.equal(ids[1], before, 'the new stop goes on the drive asked about');
  assert.ok(!planned.includes(ids[0]));

  assert.equal((await post('/apply-suggestion', { draftId: added.draft.draftId, confirmWarnings: true })).status, 200);
  const [day] = store.listDays(tripId);
  const saved = store.listDayStops(day.id).map(item => item.stop);
  assert.deepEqual(saved.map(stop => stop.placeId), ids);

  // Saved stops may change places when the traveller moves them, and they stay the same stops.
  const again = await (await ask('')).json() as Draft;
  const order = again.suggestion.days[0].placeIds, first2 = order.filter(id => ids.includes(id)).slice(0, 2);
  const swapped = await change('move-stop', { draftId: again.draftId, placeId: first2[1], dayNumber: 1, position: order.indexOf(first2[0]) + 1 });
  assert.equal(swapped.status, 200, swapped.draft.error);
  assert.equal((await post('/apply-suggestion', { draftId: swapped.draft.draftId, confirmWarnings: true })).status, 200);
  const after = store.listDayStops(day.id).map(item => item.stop);
  assert.deepEqual(after.filter(stop => ids.includes(stop.placeId!)).map(stop => stop.id), [saved[1].id, saved[0].id, ...saved.slice(2).map(stop => stop.id)]);
});

test('up to 10 stops are suggested along one drive of the saved trip, in driving order, and nothing is changed', async t => {
  const lookouts = Array.from({ length: 9 }, (_, i): Place => ({ ...place('osm:way:' + i, 'Lookout ' + i), location: { label: 'Lookout ' + i, latitude: -37.5 + i * 0.08, longitude: 144 } }));
  const far = { ...place('osm:way:far', 'Far Lookout'), location: { label: 'Far', latitude: -37.2, longitude: 144.4 } };
  let asked: AiItineraryRequest | undefined;
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
    includeSavedStop: true, requiredStops: ['Somewhere never found'],
    places: { search: async () => ({ data: [...lookouts, far], metadata: providerMetadata }) },
    itinerary: { suggest: async input => { asked = input; return { data: { days: [{ dayNumber: 1, placeIds: input.candidates.map(item => item.placeId).reverse(), stayMinutes: { 'osm:way:7': 20 } }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } }; } },
  });
  const [{ stop }] = store.listDayStops(dayId!);
  store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -37.6, longitude: 144 }, toLocation: { label: 'B', latitude: -36.8, longitude: 144 }, distanceMetres: 90_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
  const revisions = store.listRevisions(tripId).length;
  const find = (between: object) => fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ between }) });
  assert.equal((await find({ dayNumber: 1, beforeStopId: 'nothing' })).status, 422);
  assert.equal((await find({ dayNumber: 1, surprise: 1 })).status, 400);
  const response = await find({ dayNumber: 1, beforeStopId: stop.id });
  assert.equal(response.status, 200);
  const { stops } = await response.json() as { stops: Array<{ place: Place; durationMinutes: number }> };
  assert.ok(!asked!.candidates.some(item => item.placeId === far.id), 'too far off the road');
  assert.equal(stops.length, 8, 'all but the ones back at the ends');
  assert.deepEqual(stops.map(item => item.place.location.latitude), stops.map(item => item.place.location.latitude).sort((a, b) => a - b));
  assert.deepEqual(stops.map(item => item.durationMinutes), stops.map(item => item.place.id === 'osm:way:7' ? 20 : 45));
  assert.equal(store.listDayStops(dayId!).length, 1);
  assert.equal(store.listRevisions(tripId).length, revisions);

  // The drive takes 67 minutes: with 40 as the most in one go, one stop in its middle third breaks it up.
  const trip = store.get(tripId)!;
  store.update({ ...trip, preferences: { ...trip.preferences, maxLegMinutes: 40 } });
  assert.equal((await find({ dayNumber: 1, beforeStopId: stop.id })).status, 200);
  assert.ok(asked!.candidates.length > 0 && asked!.candidates.every(({ place }) => place.location.latitude > -37.34 && place.location.latitude < -37.06), asked!.candidates.map(item => item.place.location.latitude).join());
  assert.match(asked!.request!, /at most 40 minutes in one go/);
});

test('a new meal keeps its usual length when the AI gives another', async t => {
  const cafe = { ...place('osm:node:1', 'Scenic Bistro'), category: 'lunch' as const };
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [], includeSavedStop: false,
    places: { search: async () => ({ data: [cafe], metadata: providerMetadata }) },
    routing: { route: async () => ({ data: { distanceMetres: 1000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: providerMetadata }) },
    itinerary: { suggest: async () => ({ data: { days: [{ dayNumber: 1, placeIds: [cafe.id], stayMinutes: { [cafe.id]: 25 } }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } }) },
  });
  const draft = await (await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?startTime=12:00', { method: 'POST' })).json() as { daySchedules: { days: Array<{ schedule: { stops: Array<{ visitDurationMinutes: number }> } }> } };
  assert.deepEqual(draft.daySchedules.days[0].schedule.stops.map(stop => stop.visitDurationMinutes), [60]);
});

test('as ideas, each new stop comes with its day, place, time and extra driving, and saved stops are left as they are', async t => {
  const minutes = (from: { label: string }, to: { label: string }) => from.label === 'Start' && to.label === 'Start' ? 0 : [from.label, to.label].includes('Scenic View') ? 20 : 10;
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
    requiredStops: ['Nowhere'],
    routing: { route: async (from, to) => ({ data: { distanceMetres: 1000, durationSeconds: minutes(from, to) * 60, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: providerMetadata }) },
    itinerary: { suggest: async input => {
      const saved = input.lockedStops[0].placeId;
      return { data: { days: [{ dayNumber: 1, placeIds: [saved, 'osm:node:1'], stayMinutes: { [saved]: 90, 'osm:node:1': 25 } }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } };
    } },
  });
  store.updateDay({ ...store.getDay(tripId, dayId!)!, startTime: '10:00', endLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 } });
  const [{ stop }] = store.listDayStops(dayId!), revisions = store.listRevisions(tripId).length;
  const ask = (query: string) => fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary?' + query, { method: 'POST' });
  const response = await ask('as=ideas');
  assert.equal(response.status, 200);
  const { ideas, days, warnings } = await response.json() as { ideas: Array<{ place: Place }>; days: unknown[]; warnings: string[] };
  // 10:00, 10 minutes to the saved stop, its own 30 minutes and not the AI's 90, then 20 minutes.
  assert.deepEqual(ideas.map(({ place, ...idea }) => ({ id: place.id, ...idea })), [{ id: 'osm:node:1', dayNumber: 1, durationMinutes: 25, arrivalTime: '11:00', extraDrivingMinutes: 30 }]);
  assert.deepEqual(days, [{ dayNumber: 1, startTime: '10:00', stops: [{ stopId: stop.id }, { idea: 0 }] }, { dayNumber: 2, startTime: '09:00', stops: [] }]);
  assert.ok(warnings.some(warning => warning.includes('Nowhere')));
  assert.equal(store.listDayStops(dayId!).length, 1);
  assert.equal(store.listRevisions(tripId).length, revisions, 'nothing is saved');
  assert.equal((await ask('as=pins')).status, 400);
  assert.equal((await ask('as=ideas&redoDay=1')).status, 400);
});

test('ideas still come without a routing server, just with no times, and none at all is said plainly', async t => {
  const plain = await startSuggestionApi(t);
  const { ideas } = await (await fetch(plain.origin + '/api/trips/' + plain.tripId + '/suggest-itinerary?as=ideas', { method: 'POST' })).json() as { ideas: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(ideas[0]).sort(), ['dayNumber', 'durationMinutes', 'place']);
  const none = await startSuggestionApi(t, { requiredStops: [], itinerary: { suggest: async input => ({ data: { days: [{ dayNumber: 1, placeIds: [input.lockedStops[0].placeId] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' } }) } });
  const response = await fetch(none.origin + '/api/trips/' + none.tripId + '/suggest-itinerary?as=ideas', { method: 'POST' });
  assert.equal(response.status, 422);
  assert.match((await response.json() as { error: string }).error, /Nothing new that suits/);
});

/** The events of an answer asked for as a stream. */
async function askStream(url: string, body: object = {}): Promise<any[]> {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
  return (await response.text()).split('\n\n').filter(part => part.startsWith('data: ')).map(part => JSON.parse(part.slice(6)));
}
const found = (label: string, latitude: number, longitude = 144.9) => ({ label, latitude, longitude, providerPlaceId: label });
const knowing = (names: string[], suggest: ItinerarySuggestionProvider['suggest']): ItinerarySuggestionProvider => ({ suggest, ideas: async () => names.map(name => ({ name, town: 'Town', category: 'attraction' as const })) });
const geocoder = (spots: Record<string, ReturnType<typeof found>>): GeocodingProvider => ({ search: async ({ query }) => ({ data: spots[query] ? [spots[query]] : [], metadata: providerMetadata }) });
const down: PlacesProvider = { search: async () => { throw new Error('HTTP 429'); } };

test('streamed, the AI’s own places come before the plan, and one that isn’t in the plan stays an extra', async t => {
  let planning = false;
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [], geocoding: geocoder({ 'Old Bridge, Town': found('Old Bridge', -37.85), 'Mill': found('Mill', -37.86), 'Tower, Town': found('Tower', -37.87) }),
    itinerary: knowing(['Old Bridge', 'Mill', 'Tower', 'Nowhere'], async input => {
      planning = true;
      assert.ok(input.candidates.some(item => item.place.name === 'Mill'), 'found by its name alone, not under the town the AI gave');
      return { data: { days: [{ dayNumber: 1, placeIds: ['geocoded:Old Bridge'] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata };
    }),
  });
  const url = origin + '/api/trips/' + tripId + '/suggest-itinerary?as=ideas';
  const events = await askStream(url);
  assert.ok(planning);
  assert.deepEqual(events.slice(0, -1).map(event => event.idea.place.name).sort(), ['Mill', 'Old Bridge', 'Tower']);
  const last = events.at(-1);
  assert.equal(last.done, true);
  assert.deepEqual(last.ideas.map((idea: any) => idea.place.name), ['Old Bridge']);
  assert.ok(last.warnings.some((warning: string) => warning.includes('Nowhere')));

  const more = await askStream(url, { shown: [{ name: 'old bridge', latitude: -37.851, longitude: 144.9 }, { name: 'Tower', latitude: -37.87, longitude: 144.9 }] }).catch(error => error);
  assert.deepEqual(more.slice(0, -1).map((event: any) => event.idea.place.name), ['Mill'], 'nothing shown before comes again');
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"shown":[{"name":"x"}]}' })).status, 400);
});

test('with the places service down, the AI’s own places are still suggested, for the trip and for one drive', async t => {
  const names = Array.from({ length: 12 }, (_, i) => 'Bridge ' + i), spots = Object.fromEntries(names.map((name, i) => [name + ', Town', found(name, -37.5 + i * 0.04, 144)]));
  let suggested = 0;
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
    requiredStops: [], places: down, geocoding: geocoder({ ...spots, 'Bridge 0, Town': found('Bridge 0', -37.82, 144.95) }),
    itinerary: knowing(names, async input => { suggested++; return { data: { days: [{ dayNumber: 1, placeIds: [input.candidates.find(item => item.yourIdea)!.placeId] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata }; }),
  });
  const url = origin + '/api/trips/' + tripId + '/suggest-itinerary';
  const whole = (await askStream(url + '?as=ideas')).at(-1);
  assert.equal(whole.done, true);
  assert.ok(whole.warnings.some((warning: string) => /only places the AI knows/.test(warning)));
  assert.equal(suggested, 1);
  const [{ stop }] = store.listDayStops(dayId!);
  const leg = { order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -37.6, longitude: 144 }, toLocation: { label: 'B', latitude: -36.8, longitude: 144 }, distanceMetres: 90_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' };
  store.replaceRouteLegs(dayId!, [leg]);
  const drive = await askStream(url, { prompt: 'bridges', between: { dayNumber: 1, beforeStopId: stop.id, afterStopId: null } });
  assert.equal(drive.length, 11, 'ten at most, then the end');
  assert.equal(suggested, 1, 'enough found, so nothing more is asked of the AI');
  assert.equal(drive.at(-1).stops.length, 10);
});

test('a drive with no places from anywhere blames the places service, and a failure keeps what was found', async t => {
  const run = async (names: string[]) => {
    const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
      requiredStops: [], geocoding: geocoder({ 'Bridge, Town': found('Bridge', -37.2, 144) }),
      places: names.length ? { search: async () => ({ data: [{ ...place('osm:way:1', 'Lookout'), location: { label: 'Lookout', latitude: -37.3, longitude: 144 } }], metadata: providerMetadata }) } : down,
      itinerary: knowing(names, async () => { throw new Error('cut off'); }),
    });
    store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: store.listDayStops(dayId!)[0].stop.id, fromLocation: { label: 'A', latitude: -37.6, longitude: 144 }, toLocation: { label: 'B', latitude: -36.8, longitude: 144 }, distanceMetres: 90_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
    return askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary', { between: { dayNumber: 1, beforeStopId: store.listDayStops(dayId!)[0].stop.id } });
  };
  assert.match((await run([]))[0].error, /places service.*no suggestions of its own/);
  const [first, second] = await run(['Bridge']);
  assert.equal(first.idea.place.name, 'Bridge');
  assert.match(second.error, /AI service/);
});

test('with the places service down, places the map lacks are pinned near their town, and otherwise named in the error', async t => {
  const run = async (spots: Record<string, ReturnType<typeof found>>, query: string, required: string[] = []) => {
    const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
      requiredStops: required, places: down, geocoding: geocoder(spots),
      itinerary: knowing(['Old Bridge', 'Ford'], async input => ({ data: { days: [{ dayNumber: 1, placeIds: [input.candidates[0].placeId] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata })),
    });
    const [{ stop }] = store.listDayStops(dayId!);
    store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -38.4, longitude: 144.9 }, toLocation: { label: 'B', latitude: -37.4, longitude: 144.9 }, distanceMetres: 110_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
    return askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary' + query, query ? {} : { between: { dayNumber: 1, beforeStopId: stop.id } });
  };
  // 15 km off the road: too far for a place that is only listed there, but not for one the AI chose.
  const town = { Town: found('Town', -37.9, 145.07) };
  for (const [query, required] of [['', []], ['?as=ideas', ['Never found']]] as const) {
    const events = await run(town, query, [...required]);
    const places = events.slice(0, -1).map(event => event.idea.place);
    assert.deepEqual(places.map(place => [place.name, place.approximate, place.location.label]), [['Old Bridge', true, 'Town'], ['Ford', true, 'Town']]);
    assert.ok(straightLineMetres(places[0].location, places[1].location) > 100, 'both pins can be reached');
    assert.equal(events.at(-1).done, true);
    assert.match((await run({}, query))[0].error, /couldn’t be placed.*Old Bridge, Ford/);
  }
});

test('near one spot on the map, only places that close are suggested, with or without the places service', async t => {
  const asked: AiPlaceIdeasRequest[] = [], searched: PlacesSearch[] = [], log: AiLogEntry[] = [];
  let planning: AiItineraryRequest | undefined;
  const run = async (places: PlacesProvider) => {
    const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
      requiredStops: ['Never found'], places, aiLog: async entry => { log.push(entry); },
      geocoding: { ...geocoder({ 'Mill, Town': found('Mill', -36.02, 146), 'Far, Town': found('Far', -36.2, 146) }), reverse: async () => ({ data: [found('Spotville, Shire', -36, 146)], metadata: providerMetadata }) },
      itinerary: { ideas: async input => { asked.push(input); return ['Mill', 'Far'].map(name => ({ name, town: 'Town', category: 'attraction' as const })); }, suggest: async input => { planning = input; return { data: { days: [{ dayNumber: 1, placeIds: input.candidates.map(item => item.placeId) }], warnings: [] }, metadata: providerMetadata }; } },
    });
    const url = origin + '/api/trips/' + tripId + '/suggest-itinerary';
    const events = await askStream(url + '?radiusMetres=10000', { prompt: 'old things', around: { latitude: -36, longitude: 146 } });
    assert.equal(store.listDayStops(dayId!).length, 1, 'nothing is saved');
    return { url, events };
  };
  const { url, events } = await run({ search: async input => { searched.push(input); return { data: [{ ...place('osm:way:1', 'Lookout'), location: { label: 'Lookout', latitude: -36.05, longitude: 146 } }, { ...place('osm:way:2', 'Too far'), location: { label: 'Too far', latitude: -36.1, longitude: 146 } }], metadata: providerMetadata }; } });
  assert.equal(events[0].idea.place.name, 'Mill', 'the AI’s own, as soon as it is found');
  assert.deepEqual(events.at(-1).stops.map((stop: any) => stop.place.name), ['Mill', 'Lookout']);
  assert.deepEqual([asked[0].withinKm, asked[0].near, asked[0].onTheWay, asked[0].request], [10, [{ latitude: -36, longitude: 146, place: 'Spotville, Shire' }], undefined, 'old things']);
  assert.deepEqual([searched.length, searched[0].near, searched[0].radiusMetres], [1, { latitude: -36, longitude: 146 }, 10_000]);
  assert.deepEqual(planning!.candidates.map(item => item.place.name), ['Lookout']);
  assert.ok(log[0].type === 'result' && log[0].suggestions.some(({ name, outcome }) => name === 'Far' && /22 km from the spot/.test(outcome)));

  const alone = (await run(down)).events.at(-1);
  assert.deepEqual(alone.stops.map((stop: any) => stop.place.name), ['Mill']);
  assert.match(alone.warnings.join(), /only places the AI knows/);

  const post = (query: string, body: object) => fetch(url + query, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const spot = { latitude: -36, longitude: 146 };
  for (const [query, body] of [['', { around: { latitude: 91, longitude: 0 } }], ['', { around: null }], ['', { around: spot, between: { dayNumber: 1 } }], ['?as=ideas', { around: spot }], ['?redoDay=1', { around: spot }]] as const) assert.equal((await post(query, body)).status, 400, query + JSON.stringify(body));
});

test('the AI is asked for its own places again after one bad answer', async t => {
  let asked = 0;
  const { origin, tripId } = await startSuggestionApi(t, {
    requiredStops: [], places: down, geocoding: geocoder({ 'Mill, Town': found('Mill', -37.85) }),
    itinerary: { ...knowing([], async input => ({ data: { days: [{ dayNumber: 1, placeIds: [input.candidates[0].placeId] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata })),
      ideas: async () => { if (!asked++) throw new Error('timed out'); return [{ name: 'Mill', town: 'Town', category: 'attraction' }]; } },
  });
  const [first] = await askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary?as=ideas');
  assert.deepEqual([asked, first.idea?.place.name], [2, 'Mill']);
});

test('a busy or silent AI service is named as the reason, and only a busy one is asked again', async t => {
  for (const [error, tries, says] of [[new ProviderHttpError(503), 2, /^The AI service is too busy right now\. The places service didn’t answer either/], [new ProviderHttpError(429), 1, /free allowance/],
    [new DOMException('Provider request timed out.', 'TimeoutError'), 1, /^The AI service took too long to answer\./]] as const) {
    let asked = 0;
    const { origin, tripId } = await startSuggestionApi(t, {
      requiredStops: [], places: down, geocoding: geocoder({}),
      itinerary: { suggest: async () => { throw error; }, ideas: async () => { asked++; throw error; } },
    });
    for (const body of [{}, { around: { latitude: -37.9, longitude: 144.9 } }]) {
      asked = 0;
      const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.deepEqual([response.status, asked], [503, tries]);
      assert.match((await response.json() as { error: string }).error, says);
    }
  }
});

test('the AI log says what became of every place the AI named', async t => {
  const log: AiLogEntry[] = [];
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
    requiredStops: [], places: down, aiLog: async entry => { log.push(entry); },
    geocoding: geocoder({ 'Mill, Town': found('Mill', -37.9), 'Far, Town': found('Far', -37.9, 145.7), 'Depot, Town': found('Depot', -38.39) }),
    itinerary: knowing(['Mill', 'Far', 'Depot', 'Nowhere'], async input => ({ data: { days: [{ dayNumber: 1, placeIds: [input.candidates[0].placeId] }, { dayNumber: 2, placeIds: [] }], warnings: [] }, metadata: providerMetadata })),
  });
  const [{ stop }] = store.listDayStops(dayId!);
  store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -38.4, longitude: 144.9 }, toLocation: { label: 'B', latitude: -37.4, longitude: 144.9 }, distanceMetres: 110_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
  await askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary', { between: { dayNumber: 1, beforeStopId: stop.id } });
  const [entry] = log;
  assert.ok(entry.type === 'result' && log.length === 1);
  assert.deepEqual([entry.from, entry.to], ['A', 'B']);
  assert.deepEqual(entry.suggestions.map(({ name, outcome }) => [name, outcome.replace(/\d+ km/, 'N km')]), [
    ['Mill', 'Shown'], ['Far', 'Not shown: N km from the road, too far'], ['Depot', 'Not shown: too close to the start or end of the drive'],
    ['Nowhere', 'Not shown: neither the place nor its town was found on the map near the drive'],
  ]);
});

test('when none of the AI’s places suit the drive it is told why and asked again, and places at the ends are the last resort', async t => {
  const run = async (answers: string[][]) => {
    const requests: AiPlaceIdeasRequest[] = [];
    const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
      requiredStops: [], places: down,
      geocoding: { ...geocoder({ 'Mill, Town': found('Mill', -37.9), 'Far, Town': found('Far', -37.9, 145.7), 'Museum, Town': found('Museum', -37.41) }), reverse: async () => ({ data: [{ label: 'Hexham, Shire of Moyne, Victoria, Australia', latitude: 0, longitude: 0 }], metadata: providerMetadata }) },
      itinerary: { ...knowing([], async () => { throw new Error('not needed'); }), ideas: async input => { requests.push(input); return answers[requests.length - 1].map(name => ({ name, town: 'Town', category: 'attraction' })); } },
    });
    const [{ stop }] = store.listDayStops(dayId!);
    store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -38.4, longitude: 144.9 }, toLocation: { label: 'B', latitude: -37.4, longitude: 144.9 }, distanceMetres: 110_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
    return { requests, events: await askStream(origin + '/api/trips/' + tripId + '/suggest-itinerary', { between: { dayNumber: 1, beforeStopId: stop.id } }) };
  };
  const better = await run([['Far', 'Museum'], ['Mill']]);
  assert.equal(better.events[0].idea.place.name, 'Mill');
  assert.equal(better.requests[0].near[0].place, 'Hexham, Shire of Moyne, Victoria');
  assert.deepEqual(better.requests[1].unsuitable?.map(({ name, why }) => [name, /km from the road|start or end/.test(why)]), [['Far', true], ['Museum', true]]);
  const ends = (await run([['Far', 'Museum'], ['Far']])).events.at(-1);
  assert.deepEqual(ends.stops.map((item: { place: { name: string } }) => item.place.name), ['Museum']);
  assert.match(ends.warnings.join(), /near the start or end/);
  assert.match((await run([['Far'], ['Far']])).events[0].error, /none of the AI’s own suggestions suit this drive: Far/);
});

test('with two AI services asked at once, the first one’s places are on the map before the other answers, and a drive gets up to 20', async t => {
  const names = Array.from({ length: 24 }, (_, i) => 'Bridge ' + i), spots = Object.fromEntries(names.map((name, i) => [name + ', Town', found(name, -37.5 + i * 0.02, 144)]));
  const idea = (name: string) => ({ name, town: 'Town', category: 'attraction' as const });
  let slowAnswers!: () => void;
  const slow = new Promise<void>(resolve => { slowAnswers = resolve; });
  const { origin, tripId, dayId, store } = await startSuggestionApi(t, {
    requiredStops: [], places: down, geocoding: geocoder(spots),
    itinerary: { suggest: async () => { throw new Error('not needed'); }, asksBoth: true, ideas: async (_, onSome) => {
      const first = names.slice(0, 12).map(idea), second = names.slice(12).map(idea);
      onSome!(first); await slow; onSome!(second);
      return [...first, ...second];
    } },
  });
  const [{ stop }] = store.listDayStops(dayId!);
  store.replaceRouteLegs(dayId!, [{ order: 1, toStopId: stop.id, fromLocation: { label: 'A', latitude: -37.6, longitude: 144 }, toLocation: { label: 'B', latitude: -36.9, longitude: 144 }, distanceMetres: 90_000, durationSeconds: 4000, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }]);
  const response = await fetch(origin + '/api/trips/' + tripId + '/suggest-itinerary', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ between: { dayNumber: 1, beforeStopId: stop.id } }) });
  let text = '';
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    if (text.includes('"Bridge 11"')) slowAnswers();
  }
  const events = text.split('\n\n').filter(part => part.startsWith('data: ')).map(part => JSON.parse(part.slice(6)));
  assert.equal(events.at(-1).stops.length, 20);
  assert.equal(new Set(events.slice(0, -1).map(event => event.idea.place.name)).size, 20);
});
