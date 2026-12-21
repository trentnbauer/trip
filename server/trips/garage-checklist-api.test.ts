import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Garage checklist', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const garage = {
  status: () => ({ configured: true }),
  test: async () => ({ ok: true, cars: 1, ms: 1 }),
  cars: async () => [],
  car: async () => ({
    car: { id: 'car-1', odometer: 100000 },
    tasks: [
      { id: 'task-open', title: 'Brake inspection', column: 'backlog', priority: 'High', drive: 'Around the block' },
      { id: 'task-done', title: 'Oil change', column: 'done', priority: 'Low' },
    ],
    reminders: [
      { id: 'rem-date', title: 'Registration', dueDate: '2027-03-13', done: false, manual: false },
      { id: 'rem-odo', title: 'Oil service', dueDate: '', dueOdo: 100100, done: false, manual: false },
      { id: 'rem-overdue', title: 'Tyres', dueDate: '2027-03-01', done: false, manual: false },
      { id: 'rem-future', title: 'Brake fluid', dueDate: '2027-04-20', done: false, manual: false },
      { id: 'rem-done', title: 'Completed', dueDate: '2027-03-12', done: true, manual: false },
      { id: 'rem-manual', title: 'Saved job', dueDate: '2027-03-12', done: false, manual: true },
    ],
  }),
  fuelSummary: async () => ({ distanceUnit: 'km' as const, volumeUnit: 'L' as const, economy: null, lastPriceByGrade: [] }),
};

test('returns live open Garage tasks, driving warnings and reminders due during a trip', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-checklist-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', notes: '' });
  const stop = trips.createStop({ name: 'Finish', category: 'attraction', location: { label: 'Finish', latitude: -38, longitude: 145 },
    durationMinutes: 15, origin: 'manual' });
  trips.addStopToDay(day.id, stop.id, 1);
  trips.replaceRouteLegs(day.id, [{ order: 1, toStopId: stop.id, fromLocation: trip.startLocation, toLocation: stop.location,
    distanceMetres: 120_000, durationSeconds: 3600, provider: 'test', calculatedAt: '2026-12-20T00:00:00Z' }]);
  links.set(trip.id, 'car-1', 'Test vehicle', 'km', 'L');
  const server = createServer(createHandler({ tripStore: trips, garageVehicleStore: links, garageAdmin: garage })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/garage-checklist`);
  assert.equal(response.status, 200);
  const result = await response.json() as {
    currentOdometer: number; tripDistance: number; projectedOdometer: number;
    openTasks: Array<{ id: string; drivingRestriction?: string }>;
    drivingWarnings: Array<{ id: string }>;
    dueReminders: Array<{ id: string; reasons: string[] }>;
  };
  assert.equal(result.currentOdometer, 100000);
  assert.equal(result.tripDistance, 120);
  assert.equal(result.projectedOdometer, 100120);
  assert.deepEqual(result.openTasks.map(x => x.id), ['task-open']);
  assert.equal(result.openTasks[0].drivingRestriction, 'Around the block');
  assert.deepEqual(result.drivingWarnings.map(x => x.id), ['task-open']);
  assert.deepEqual(result.dueReminders.map(x => x.id), ['rem-date', 'rem-odo', 'rem-overdue']);
  assert.deepEqual(result.dueReminders[0].reasons, ['due_during_trip']);
  assert.deepEqual(result.dueReminders[1].reasons, ['due_by_odometer']);
  assert.deepEqual(result.dueReminders[2].reasons, ['overdue_date']);
});

test('returns an empty checklist when no Garage car is linked', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-checklist-unlinked-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, garageVehicleStore: links, garageAdmin: garage })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/garage-checklist`)).status, 404);
});
