import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES, type Trip, type TripDay } from '../trips/model.ts';
import { exportTripJson } from './json.ts';

const trip: Trip = {
  id: 'internal-trip-id', name: 'Example trip', status: 'planned',
  startDate: '2027-03-12', endDate: '2027-03-13',
  startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  preferences: { ...DEFAULT_TRIP_PREFERENCES },
  createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
};
const day = (dayNumber: number): TripDay => ({
  id: 'day-' + dayNumber, tripId: trip.id, dayNumber, date: '2027-03-' + String(11 + dayNumber).padStart(2, '0'), notes: 'Day notes',
});
const stop = (id: string, name: string) => ({
  id, name, category: 'attraction' as const,
  location: { label: name, latitude: -37.7, longitude: 144.8 },
  durationMinutes: 30, origin: 'manual' as const,
});

test('exports a versioned trip document with ordered stops and route metadata', () => {
  const first = stop('stop-1', 'First');
  const second = stop('stop-2', 'Second');
  const output = JSON.parse(exportTripJson(trip, [{
    day: day(1),
    stops: [
      { association: { id: 'a2', tripDayId: 'day-1', stopId: second.id, order: 2, locked: false }, stop: second },
      { association: { id: 'a1', tripDayId: 'day-1', stopId: first.id, order: 1, plannedArrival: '09:30', locked: true }, stop: first },
    ],
    routeLegs: [{
      id: 'leg-1', tripDayId: 'day-1', order: 1, toStopId: first.id,
      fromLocation: trip.startLocation, toLocation: first.location,
      distanceMetres: 1200, durationSeconds: 240, provider: 'test-router',
      calculatedAt: '2026-12-20T00:00:00.000Z', geometry: 'encoded-route', tollMetres: 800,
    }],
  }], { now: new Date('2026-12-21T08:00:00.000Z') })) as any;

  assert.equal(output.format, 'trip-itinerary');
  assert.equal(output.formatVersion, 1);
  assert.equal(output.exportedAt, '2026-12-21T08:00:00.000Z');
  assert.equal(output.trip.name, trip.name);
  assert.equal(output.trip.id, undefined);
  assert.deepEqual(output.days[0].stops.map((item: any) => item.stop.name), ['First', 'Second']);
  assert.equal(output.days[0].stops[0].association.plannedArrival, '09:30');
  assert.equal(output.days[0].stops[0].association.locked, true);
  assert.equal(output.days[0].routeLegs[0].geometry, 'encoded-route');
  assert.equal(output.days[0].routeLegs[0].tollMetres, 800);
});

test('exports only selected days in day order', () => {
  const output = JSON.parse(exportTripJson(trip, [
    { day: day(2), stops: [], routeLegs: [] },
    { day: day(1), stops: [], routeLegs: [] },
  ], { selectedDayNumbers: [2], now: new Date('2026-12-21T08:00:00.000Z') })) as any;
  assert.deepEqual(output.days.map((item: any) => item.dayNumber), [2]);
});

test('rejects an invalid export timestamp', () => {
  assert.throws(() => exportTripJson(trip, [], { now: new Date(Number.NaN) }), /valid date/i);
});
