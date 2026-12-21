import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTripCompletionOutcome } from './completion.ts';
import type { TripSnapshot } from './model.ts';

const snapshot: TripSnapshot = {
  trip: { id: 'trip-1', name: 'Example', status: 'planned', startLocation: { label: 'Start', latitude: 1, longitude: 2 },
    preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'sealed_preferred',
      interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  days: [{ day: { id: 'day-1', tripId: 'trip-1', dayNumber: 1, notes: '' },
    stops: [
      { stop: { id: 'stop-1', name: 'Visited', category: 'attraction', location: { label: 'A', latitude: 1, longitude: 2 }, durationMinutes: 30, origin: 'manual' },
        association: { id: 'assoc-1', tripDayId: 'day-1', stopId: 'stop-1', order: 1, visitedAt: '2026-01-02T10:00:00.000Z', locked: false } },
      { stop: { id: 'stop-2', name: 'Skipped', category: 'attraction', location: { label: 'B', latitude: 2, longitude: 3 }, durationMinutes: 30, origin: 'manual' },
        association: { id: 'assoc-2', tripDayId: 'day-1', stopId: 'stop-2', order: 2, locked: false } },
    ],
    routeLegs: [{ id: 'leg-1', tripDayId: 'day-1', order: 1, fromLocation: { label: 'A', latitude: 1, longitude: 2 },
      toLocation: { label: 'B', latitude: 2, longitude: 3 }, distanceMetres: 12500, durationSeconds: 900, provider: 'test', calculatedAt: '2026-01-01T00:00:00.000Z' }],
  }],
};

test('records visited and skipped stops without changing the plan', () => {
  const before = structuredClone(snapshot);
  const result = buildTripCompletionOutcome(snapshot, { completedAt: '2026-01-03T18:00:00Z' });
  assert.equal(result.tripId, 'trip-1');
  assert.equal(result.distanceSource, 'planned_route');
  assert.equal(result.distanceMetres, 12500);
  assert.deepEqual(result.stops.map(s => [s.stopId, s.outcome]), [['stop-1', 'visited'], ['stop-2', 'skipped']]);
  assert.deepEqual(snapshot, before);
});

test('prefers recorded track distance, then odometer, then planned route', () => {
  assert.equal(buildTripCompletionOutcome(snapshot, { trackDistanceMetres: 16000 }).distanceSource, 'recorded_track');
  assert.equal(buildTripCompletionOutcome(snapshot, { startOdometer: 100, endOdometer: 110, odometerUnit: 'km' }).distanceMetres, 10000);
  assert.equal(buildTripCompletionOutcome(snapshot, { startOdometer: 100, endOdometer: 110, odometerUnit: 'mi' }).distanceMetres, 16093.44);
});

test('rejects incomplete or decreasing odometer readings and invalid times', () => {
  assert.throws(() => buildTripCompletionOutcome(snapshot, { startOdometer: 100 }), /Both start and end/);
  assert.throws(() => buildTripCompletionOutcome(snapshot, { startOdometer: 101, endOdometer: 100, odometerUnit: 'km' }), /cannot be lower/);
  assert.throws(() => buildTripCompletionOutcome(snapshot, { startOdometer: 1, endOdometer: 2 }), /unit must be km or mi/);
  assert.throws(() => buildTripCompletionOutcome(snapshot, { actualStartedAt: 'not-a-date' }), /valid ISO 8601/);
  assert.throws(() => buildTripCompletionOutcome(snapshot, { actualStartedAt: '2026-01-03T18:00:00Z', actualEndedAt: '2026-01-03T17:00:00Z' }), /cannot be before/);
});

test('keeps unknown distance when no measured or planned route distance exists', () => {
  const empty = { ...snapshot, days: [{ ...snapshot.days[0], routeLegs: [] }] };
  const result = buildTripCompletionOutcome(empty);
  assert.equal(result.distanceSource, 'unknown');
  assert.equal('distanceMetres' in result, false);
});
