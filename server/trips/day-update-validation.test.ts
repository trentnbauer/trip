import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTripDayUpdate } from './day-update-validation.ts';
import type { TripDay } from './model.ts';

const existingDay = (): TripDay => ({
  id: 'day-id',
  tripId: 'trip-id',
  dayNumber: 2,
  date: '2027-03-13',
  startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  endLocation: { label: 'Example finish', latitude: -38.1, longitude: 145.2 },
  notes: 'Original notes',
});

test('updates only supplied day fields and preserves the rest', () => {
  const result = parseTripDayUpdate({ notes: 'Updated notes' }, existingDay());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.notes, 'Updated notes');
    assert.equal(result.value.dayNumber, 2);
    assert.equal(result.value.date, '2027-03-13');
    assert.equal(result.value.startLocation?.label, 'Example start');
  }
});

test('allows clearing optional date and locations with null', () => {
  const result = parseTripDayUpdate({ date: null, startLocation: null, endLocation: null }, existingDay());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.date, undefined);
    assert.equal(result.value.startLocation, undefined);
    assert.equal(result.value.endLocation, undefined);
    assert.equal('date' in result.value, true);
    assert.equal('startLocation' in result.value, true);
    assert.equal('endLocation' in result.value, true);
  }
});

test('rejects non-object bodies, unknown keys and server-owned IDs', () => {
  assert.equal(parseTripDayUpdate(null, existingDay()).ok, false);
  assert.equal(parseTripDayUpdate([], existingDay()).ok, false);
  const result = parseTripDayUpdate({ id: 'other', tripId: 'other', createdAt: 'x' }, existingDay());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'id'));
    assert.ok(result.issues.some(issue => issue.path === 'tripId'));
    assert.ok(result.issues.some(issue => issue.path === 'createdAt'));
  }
});

test('rejects invalid day numbers, dates, locations and notes', () => {
  const result = parseTripDayUpdate({
    dayNumber: 0,
    date: '2027-02-30',
    endLocation: { label: 'Bad', latitude: 91, longitude: 0 },
    notes: 'x'.repeat(4001),
  }, existingDay());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'dayNumber'));
    assert.ok(result.issues.some(issue => issue.path === 'date'));
    assert.ok(result.issues.some(issue => issue.path === 'endLocation.latitude'));
    assert.ok(result.issues.some(issue => issue.path === 'notes'));
  }
});

test('a start time and an arrival time take each other’s place', () => {
  const times = (input: object, existing: object = {}) => {
    const result = parseTripDayUpdate(input, { ...existingDay(), ...existing });
    return result.ok ? [result.value.startTime, result.value.arriveTime] : result.issues.map(issue => issue.path);
  };
  const arriving = { startTime: '07:40', arriveTime: '17:00' }; // the start is worked out
  assert.deepEqual(times({ arriveTime: '17:00' }, { startTime: '09:00' }), [undefined, '17:00']);
  assert.deepEqual(times({ startTime: '08:00' }, arriving), ['08:00', undefined]);
  assert.deepEqual(times({ notes: 'x' }, arriving), [undefined, '17:00']);
  assert.deepEqual(times({ arriveTime: null }, arriving), ['07:40', undefined]);
  assert.deepEqual(times({ startTime: '08:00', arriveTime: '17:00' }), ['arriveTime']);
  assert.deepEqual(times({ arriveTime: '25:00' }), ['arriveTime']);
});
