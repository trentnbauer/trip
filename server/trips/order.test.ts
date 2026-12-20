import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reorderTripDayStops } from './order.ts';
import type { TripDayStop } from './model.ts';

const associations = (): TripDayStop[] => [
  { id: 'a1', tripDayId: 'day-1', stopId: 'stop-a', order: 1, locked: false },
  { id: 'b1', tripDayId: 'day-1', stopId: 'stop-b', order: 2, locked: true, plannedArrival: '12:00' },
  { id: 'c1', tripDayId: 'day-1', stopId: 'stop-c', order: 3, locked: false, plannedDeparture: '15:30' },
];

test('reorders stops and normalises order numbers from one', () => {
  const result = reorderTripDayStops(associations(), ['stop-c', 'stop-a', 'stop-b']);
  assert.deepEqual(result.map(item => [item.stopId, item.order]), [
    ['stop-c', 1], ['stop-a', 2], ['stop-b', 3],
  ]);
});

test('preserves association IDs, day ownership, schedule fields and locked state', () => {
  const result = reorderTripDayStops(associations(), ['stop-b', 'stop-a', 'stop-c']);
  assert.deepEqual(result[0], {
    id: 'b1', tripDayId: 'day-1', stopId: 'stop-b', order: 1, locked: true, plannedArrival: '12:00',
  });
  assert.equal(result[2].plannedDeparture, '15:30');
});

test('does not mutate the original associations', () => {
  const current = associations();
  const before = structuredClone(current);
  reorderTripDayStops(current, ['stop-c', 'stop-b', 'stop-a']);
  assert.deepEqual(current, before);
});

test('allows an empty itinerary', () => {
  assert.deepEqual(reorderTripDayStops([], []), []);
});

test('rejects duplicate current stops and duplicate requested IDs', () => {
  const duplicateCurrent = associations();
  duplicateCurrent[1].stopId = 'stop-a';
  assert.throws(() => reorderTripDayStops(duplicateCurrent, ['stop-a', 'stop-c']), /same stop more than once/i);
  assert.throws(() => reorderTripDayStops(associations(), ['stop-a', 'stop-a', 'stop-c']), /duplicate stop IDs/i);
});

test('rejects missing, extra or unknown stop IDs', () => {
  assert.throws(() => reorderTripDayStops(associations(), ['stop-a', 'stop-b']), /every current stop exactly once/i);
  assert.throws(() => reorderTripDayStops(associations(), ['stop-a', 'stop-b', 'unknown']), /every current stop exactly once/i);
});

test('rejects blank stop IDs', () => {
  assert.throws(() => reorderTripDayStops(associations(), ['stop-a', ' ', 'stop-c']), /non-empty string/i);
});
