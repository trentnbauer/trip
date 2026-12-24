import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { parseTripCreate } from './validation.ts';
import type { TripCompletionOutcome } from './completion.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Completion test', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const outcome = (tripId: string): TripCompletionOutcome => ({
  tripId, completedAt: '2027-03-13T18:00:00Z', actualStartedAt: '2027-03-12T08:00:00Z',
  actualEndedAt: '2027-03-13T17:30:00Z', distanceMetres: 125000, distanceSource: 'odometer', stops: [],
});

test('stores start, completion history and reopen state without losing prior outcomes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), lifecycle = openTripCompletionStore(path);
  t.after(() => { lifecycle.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  assert.equal(lifecycle.get(trip.id).startedAt, undefined);
  assert.equal(lifecycle.start(trip.id, '2027-03-12T08:00:00Z').startedAt, '2027-03-12T08:00:00Z');
  const completed = lifecycle.complete(trip.id, outcome(trip.id), 'revision-1');
  assert.equal(completed.completedAt, '2027-03-13T18:00:00Z');
  assert.equal(lifecycle.history(trip.id).length, 1);
  assert.equal(lifecycle.reopen(trip.id), true);
  assert.equal(lifecycle.get(trip.id).completedAt, undefined);
  assert.equal(lifecycle.history(trip.id).length, 1);
  assert.equal(lifecycle.get(trip.id).startedAt, '2027-03-12T08:00:00Z', 'a reopened trip is still under way');
  assert.deepEqual(Object.keys(lifecycle.started()), [trip.id]);
});

test('rejects a second completion until the trip is reopened and cascades history on trip deletion', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-delete-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), lifecycle = openTripCompletionStore(path);
  t.after(() => { lifecycle.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  lifecycle.complete(trip.id, outcome(trip.id));
  assert.throws(() => lifecycle.complete(trip.id, outcome(trip.id)), /already completed/);
  trips.delete(trip.id);
  assert.deepEqual(lifecycle.history(trip.id), []);
});
