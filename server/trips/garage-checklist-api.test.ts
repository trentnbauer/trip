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

const tripInput = (dates: object = { startDate: '2027-03-12', endDate: '2027-03-13' }) => {
  const result = parseTripCreate({ name: 'Garage checklist', ...dates,
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const garage = {
  status: () => ({ configured: true, address: 'https://garage.example.com/app/' }),
  test: async () => ({ ok: true, cars: 1, ms: 1 }),
  cars: async () => [],
  car: async () => ({
    car: { id: 'car-1', odometer: 100000 },
    tasks: [
      { id: 'task-open', title: 'Brake inspection', column: 'backlog', priority: 'High', drive: 'Around the block' },
      { id: 'task-done', title: 'Oil change', column: 'done', priority: 'Low', doneAt: '2020-01-01' },
      { id: 'task-ticked', title: 'Wipers', column: 'done', priority: 'Low', doneAt: '2099-01-01' },
      { id: 'task-raised', title: 'Coolant', column: 'doing', priority: 'Low', drive: 'N/A', scheduleId: 'rem-raised' },
    ],
    reminders: [
      { id: 'rem-date', title: 'Registration', dueDate: '2027-03-13', done: false, manual: false },
      { id: 'rem-odo', title: 'Oil service', dueDate: '', dueOdo: 100100, done: false, manual: false },
      { id: 'rem-margin', title: 'Rotate tyres', dueDate: '', dueOdo: 100200, done: false, manual: false },
      { id: 'rem-worked', title: 'Filter', dueDate: '', dueOdo: '', due: { status: 'soon', date: null, odometer: 100110 }, done: false, manual: false },
      { id: 'rem-raised', title: 'Coolant', dueDate: '2027-03-12', done: false, manual: false },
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
    openTasks: Array<{ id: string; url: string; drivingRestriction?: string; reminder?: { reasons: string[] } }>;
    closedTasks: Array<{ id: string }>;
    drivingWarnings: Array<{ id: string }>;
    dueReminders: Array<{ id: string; reasons: string[] }>;
  };
  assert.equal(result.currentOdometer, 100000);
  assert.equal(result.tripDistance, 120);
  assert.equal(result.projectedOdometer, 100120);
  assert.deepEqual(result.openTasks.map(x => x.id), ['task-open', 'task-raised']);
  assert.equal(result.openTasks[0].url, 'https://garage.example.com/app/task/task-open');
  assert.deepEqual(result.openTasks[1].reminder?.reasons, ['due_during_trip']);
  assert.deepEqual(result.closedTasks.map(x => x.id), ['task-ticked']);
  assert.equal(result.openTasks[0].drivingRestriction, 'Around the block');
  assert.deepEqual(result.drivingWarnings.map(x => x.id), ['task-open']);
  assert.deepEqual(result.dueReminders.map(x => x.id), ['rem-date', 'rem-odo', 'rem-worked', 'rem-overdue']);
  assert.deepEqual(result.dueReminders[0].reasons, ['due_during_trip']);
  assert.deepEqual(result.dueReminders[1].reasons, ['due_by_odometer']);
  assert.deepEqual(result.dueReminders[2].reasons, ['due_by_odometer'], "Garage's own due reading is used when none is saved"); assert.deepEqual(result.dueReminders[3].reasons, ['overdue_date']);
  const list = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/garage-checklist`;
  const wider = await (await fetch(list + '?marginKm=80')).json() as typeof result;
  assert.deepEqual(wider.dueReminders.find(x => x.id === 'rem-margin')?.reasons, ['due_within_margin']);
  assert.equal((await (await fetch(list + '?marginKm=79')).json() as typeof result).dueReminders.some(x => x.id === 'rem-margin'), false);
  for (const bad of ['-1', 'x', '10001', '']) assert.equal((await fetch(list + '?marginKm=' + bad)).status, 400);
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

test('a trip with no dates or route still lists what limits driving first, then what is due soon', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-checklist-undated-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path), trip = trips.create(tripInput({}));
  links.set(trip.id, 'car-1', 'Test vehicle', 'km', 'L');
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const merc = { ...garage, car: async () => ({ car: { id: 'car-1', odometer: 5000 },
    tasks: [{ id: 'paint', title: 'Paint', column: 'backlog', drive: 'N/A' }, { id: 'valves', title: 'Valves', column: 'next', due: day(5) },
      { id: 'pedal', title: 'Brake pedal spongey', column: 'progress', drive: 'Around the block' }, { id: 'line', title: 'Brake line', column: 'hold', drive: 'Moving in garage' }],
    reminders: [{ id: 'oil', title: 'Oil', dueDate: '', dueOdo: 5400, due: { status: 'soon', date: '', odometer: 5400 } },
      { id: 'belt', title: 'Belt', dueDate: day(10) }, { id: 'coolant', title: 'Coolant', dueDate: day(40), due: { status: 'upcoming', date: day(40), odometer: null } }] }) };
  const server = createServer(createHandler({ tripStore: trips, garageVehicleStore: links, garageAdmin: merc })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const result = await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}/garage-checklist`)).json() as any;
  assert.deepEqual(result.openTasks.map((x: any) => x.id), ['line', 'pedal', 'paint', 'valves']);
  assert.deepEqual(result.openTasks.map((x: any) => x.reminder?.reasons), [undefined, undefined, undefined, ['due_by_date']]);
  assert.deepEqual(result.dueReminders.map((x: any) => [x.id, x.reasons]), [['oil', ['soon_in_garage']], ['belt', ['due_by_date']]]);
});
