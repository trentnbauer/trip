import assert from 'node:assert/strict';
import { test } from 'node:test';
import { garageCarFuel, summariseGarageFuel, type GarageFuelRecord } from './garage-fuel.ts';

const records: GarageFuelRecord[] = [
  { id: 'f1', type: 'Fuel', fuelMode: true, date: '2026-10-01', odo: '10000', gallons: '40', cost: '80', title: '95 RON' },
  { id: 'f2', type: 'Fuel', fuelMode: true, date: '2026-10-15', odo: '10500', gallons: '42', cost: '88.2', title: '95 RON' },
  { id: 'f3', type: 'Fuel', fuelMode: true, date: '2026-10-20', odo: '10600', gallons: '10', cost: '22', title: '98 RON', partial: true },
  { id: 'f4', type: 'Fuel', fuelMode: true, date: '2026-11-01', odo: '11000', gallons: '40', cost: '92', title: '95 RON' },
  { id: 'f5', type: 'Service', date: '2026-11-02', odo: '11000', cost: '500' },
  { id: 'f6', type: 'Fuel', fuelMode: true, date: '2026-11-03', odo: '11050', gallons: '20', cost: '50', title: 'Diesel', missed: true },
];

test('calculates weighted L/100km from consecutive full-tank fills and lists the fill-ups used', () => {
  const result = summariseGarageFuel(records, 'km');
  assert.deepEqual(result.economy, { value: 8.2, unit: 'L/100km', fillupRecordIds: ['f2', 'f4'] });
  assert.equal(result.volumeUnit, 'L');
  assert.equal(result.usualGrade, '95 RON');
});

test('calculates MPG for a miles-based Garage and converts price to cost per gallon', () => {
  const result = summariseGarageFuel(records, 'mi');
  assert.equal(result.economy?.unit, 'mpg');
  assert.equal(result.economy?.value, 12.2);
  assert.equal(result.volumeUnit, 'gal');
  assert.deepEqual(result.lastPriceByGrade.find(x => x.grade === '95 RON'), {
    grade: '95 RON', pricePerUnit: 2.3, recordId: 'f4', date: '2026-11-01',
  });
});

test('returns no economy when there are not two valid full-tank odometer readings', () => {
  assert.equal(summariseGarageFuel([records[0]], 'km').economy, null);
});

test('ignores malformed, missed and non-fuel records', () => {
  const result = summariseGarageFuel([
    ...records,
    { id: 'bad', type: 'Fuel', fuelMode: true, date: 'bad', odo: 'bad', gallons: '0', cost: '0' },
  ], 'km');
  assert.deepEqual(result.economy?.fillupRecordIds, ['f2', 'f4']);
});

test('reads fill-ups as Garage\'s API returns them: no fuelMode flag, numbers not strings, newest first', () => {
  // The shape GET /api/v1/cars/:id returned from ghcr.io/trentnbauer/garage:0 in Dec 2026.
  const history: GarageFuelRecord[] = [
    { id: 'b', type: 'Fuel', date: '2026-11-08', odo: 10500, gallons: 40, cost: null as unknown as string, partial: false, title: 'Petrol — 91 / Regular' },
    { id: 'a', type: 'Fuel', date: '2026-11-01', odo: 10000, gallons: 30, cost: null as unknown as string, partial: false, title: 'Petrol — 91 / Regular' },
  ];
  const result = summariseGarageFuel(history, 'km');
  assert.equal(result.economy?.value, 8);
  assert.deepEqual(result.economy?.fillupRecordIds, ['b']);
});

test("uses Garage's own economy when it sends one in the same units", () => {
  const fuel = (economy: unknown) => garageCarFuel({ history: records, fuel: { economy } }, 'km').economy?.value;
  assert.equal(fuel({ value: 7.9, unit: 'L/100km' }), 7.9);
  for (const other of [undefined, null, { value: 30, unit: 'mpg' }, { value: '7.9', unit: 'L/100km' }, { value: 0, unit: 'L/100km' }]) assert.equal(fuel(other), 8.2);
});
