import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import type { Place } from './model.ts';
import { UnsupportedProviderCapabilityError, type AiItineraryRequest, type ItinerarySuggestionProvider, type PlacesProvider, type RoutingProvider } from '../providers/contracts.ts';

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
  itinerary?: ItinerarySuggestionProvider;
  routing?: RoutingProvider;
  dailyDrivingMaxMinutes?: number;
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-suggestions-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Suggestion test',
    startDate: '2027-03-12',
    endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
    preferences: {
      interests: ['scenic'],
      exclusions: ['Closed'],
      requiredStops: options.requiredStops ?? ['Scenic View'],
      dailyDrivingTargetMinutes: 180,
      dailyDrivingMaxMinutes: options.dailyDrivingMaxMinutes ?? 300,
    },
  });
  if (!parsed.ok) throw new Error('Test trip input was invalid.');
  const trip = store.create(parsed.value);
  if (options.includeSavedStop !== false) {
    const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
    const stop = store.createStop({
      name: 'Saved Stop', category: 'attraction',
      location: { label: 'Saved Stop', latitude: -37.82, longitude: 144.92 },
      durationMinutes: 30, origin: 'manual',
    });
    store.addStopToDay(day.id, stop.id, 1);
  }
  const defaultPlaces: PlacesProvider = {
    search: async () => ({ data: [place('osm:node:1', 'Scenic View'), place('osm:node:2', 'Closed Cafe')], metadata: providerMetadata }),
  };
  let capturedRequest: AiItineraryRequest | undefined;
  const defaultAi: ItinerarySuggestionProvider = {
    suggest: async input => {
      capturedRequest = input;
      return {
        data: { days: [{ dayNumber: 1, placeIds: input.requiredPlaceIds.length ? input.requiredPlaceIds : [input.candidates[0].placeId] }], warnings: [] },
        metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' },
      };
    },
  };
  const server = createServer(createHandler({ tripStore: store, providers: {
    places: options.places ?? defaultPlaces,
    itinerary: options.itinerary ?? defaultAi,
    ...(options.routing ? { routing: options.routing } : {}),
  } }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { origin: 'http://127.0.0.1:' + address.port, tripId: trip.id, captured: () => capturedRequest };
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
    unresolvedRequiredStops: string[];
  };
  const request = captured();
  assert.ok(request);
  assert.equal(request.trip.preferences.interests[0], 'scenic');
  assert.equal(request.candidates.length, 2);
  const savedStop = request.candidates.find(candidate => candidate.place.name === 'Saved Stop');
  assert.ok(savedStop);
  assert.ok(request.requiredPlaceIds.includes(savedStop.placeId));
  assert.ok(request.requiredPlaceIds.includes('osm:node:1'));
  assert.equal(body.candidates.some(candidate => candidate.name === 'Closed Cafe'), false);
  assert.deepEqual(body.unresolvedRequiredStops, []);
  assert.equal(body.candidateSources[0].provider, 'test-places');
  assert.equal(body.suggestionMetadata.provider, 'test-ai');
  assert.ok(body.suggestion.warnings.some(warning => warning.includes('Route feasibility')));
  assert.equal(body.suggestion.days[0].placeIds.length, 2);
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
  assert.equal(upstream.status, 502);
  assert.doesNotMatch(await upstream.text(), /private upstream detail/);

  const invalidAi = await startSuggestionApi(t, {
    includeSavedStop: false,
    requiredStops: [],
    itinerary: { suggest: async () => ({
      data: { days: [{ dayNumber: 1, placeIds: ['invented-place'] }], warnings: [] },
      metadata: { provider: 'test-ai', retrievedAt: '2026-12-20T00:00:00.000Z' },
    }) },
  });
  const invalid = await fetch(invalidAi.origin + '/api/trips/' + invalidAi.tripId + '/suggest-itinerary', { method: 'POST' });
  assert.equal(invalid.status, 502);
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
