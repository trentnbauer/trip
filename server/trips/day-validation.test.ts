import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTripDayCreate } from './day-validation.ts';

const validDay = () => ({
  dayNumber: 2,
  date: '2027-03-13',
  startLocation: { label: 'Example town', latitude: -37.8, longitude: 144.9 },
  endLocation: { label: 'Example coast', latitude: -38.1, longitude: 145.2 },
  notes: 'Allow time for photographs.',
});

test('parses a valid day and supplies empty notes by default', () => {
  const input = validDay();
  input.notes = undefined as any;
  const result = parseTripDayCreate(input);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.dayNumber, 2);
    assert.equal(result.value.notes, '');
    assert.equal('tripId' in result.value, false);
  }
});

test('rejects non-plain objects', () => {
  assert.equal(parseTripDayCreate(null).ok, false);
  assert.equal(parseTripDayCreate([]).ok, false);
  assert.equal(parseTripDayCreate(Object.assign(Object.create({ inherited: true }), validDay())).ok, false);
});

test('rejects invalid day numbers and impossible dates', () => {
  const input: any = validDay();
  input.dayNumber = 0;
  input.date = '2027-02-30';
  const result = parseTripDayCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'dayNumber'));
    assert.ok(result.issues.some(issue => issue.path === 'date'));
  }
});

test('validates optional locations and notes', () => {
  const input: any = validDay();
  input.startLocation.latitude = 91;
  input.notes = 'x'.repeat(4001);
  const result = parseTripDayCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'startLocation.latitude'));
    assert.ok(result.issues.some(issue => issue.path === 'notes'));
  }
});

test('trims location labels and keeps omitted locations optional', () => {
  const result = parseTripDayCreate({ dayNumber: 1, startLocation: { label: '  Example  ', latitude: 1, longitude: 2 } });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.startLocation?.label, 'Example');
    assert.equal(result.value.endLocation, undefined);
  }
});
