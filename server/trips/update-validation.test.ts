import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTripCreate } from './validation.ts';
import { parseTripUpdate } from './update-validation.ts';
import type { Trip } from './model.ts';

function existingTrip(): Trip {
  const parsed = parseTripCreate({
    name: 'Example trip',
    startDate: '2027-03-12',
    endDate: '2027-03-14',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
    endLocation: { label: 'Example finish', latitude: -38.1, longitude: 145.2 },
    preferences: {
      dailyDrivingTargetMinutes: 180,
      dailyDrivingMaxMinutes: 300,
      lunchWindow: { start: '11:00', end: '14:00' },
    },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  return {
    id: 'trip-id',
    status: 'draft',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...parsed.value,
  };
}

test('updates only supplied fields and preserves the rest of the trip', () => {
  const result = parseTripUpdate({ name: '  New name  ', status: 'planned' }, existingTrip());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.name, 'New name');
    assert.equal(result.value.status, 'planned');
    assert.equal(result.value.startDate, '2027-03-12');
    assert.equal(result.value.endLocation?.label, 'Example finish');
    assert.equal(result.value.preferences.dailyDrivingMaxMinutes, 300);
  }
});

test('merges partial preferences and meal windows without resetting other settings', () => {
  const result = parseTripUpdate({
    preferences: { dailyDrivingTargetMinutes: 150, lunchWindow: { start: '12:00' } },
  }, existingTrip());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.preferences.dailyDrivingTargetMinutes, 150);
    assert.equal(result.value.preferences.dailyDrivingMaxMinutes, 300);
    assert.deepEqual(result.value.preferences.lunchWindow, { start: '12:00', end: '14:00' });
    assert.deepEqual(result.value.preferences.dinnerWindow, { start: '17:00', end: '20:00' });
  }
});

test('the longest drive in one go is optional, checked and can be cleared', () => {
  const save = (maxLegMinutes: unknown, trip = existingTrip()) => parseTripUpdate({ preferences: { maxLegMinutes } }, trip);
  const set = save(90);
  assert.ok(set.ok && set.value.preferences.maxLegMinutes === 90);
  const kept = parseTripUpdate({ preferences: { dailyDrivingTargetMinutes: 150 } }, { ...existingTrip(), ...set.value } as Trip);
  assert.ok(kept.ok && kept.value.preferences.maxLegMinutes === 90);
  const cleared = save(null, { ...existingTrip(), ...set.value } as Trip);
  assert.ok(cleared.ok && !('maxLegMinutes' in cleared.value.preferences));
  for (const wrong of [0, 1.5, 1441, '60']) assert.equal(save(wrong).ok, false, String(wrong));
});

test('allows nullable optional fields to clear dates and end location', () => {
  const result = parseTripUpdate({ startDate: null, endDate: null, endLocation: null }, existingTrip());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.startDate, undefined);
    assert.equal(result.value.endDate, undefined);
    assert.equal(result.value.endLocation, undefined);
  }
});

test('rejects non-object bodies, unknown fields and server-owned fields', () => {
  const trip = existingTrip();
  assert.equal(parseTripUpdate(null, trip).ok, false);
  assert.equal(parseTripUpdate([], trip).ok, false);
  const result = parseTripUpdate({ id: 'another-id', createdAt: '2027-02-01', unexpected: true }, trip);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'id'));
    assert.ok(result.issues.some(issue => issue.path === 'createdAt'));
    assert.ok(result.issues.some(issue => issue.path === 'unexpected'));
  }
});

test('rejects invalid status, dates, coordinates and preferences', () => {
  const result = parseTripUpdate({
    status: 'deleted',
    endDate: '2027-02-30',
    startLocation: { label: 'Bad location', latitude: 100, longitude: 0 },
    preferences: { dailyDrivingTargetMinutes: 400, dailyDrivingMaxMinutes: 200 },
  }, existingTrip());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'status'));
    assert.ok(result.issues.some(issue => issue.path === 'endDate'));
    assert.ok(result.issues.some(issue => issue.path === 'startLocation.latitude'));
    assert.ok(result.issues.some(issue => issue.path === 'preferences.dailyDrivingTargetMinutes'));
  }
});

test('marks nullable optional fields as explicitly cleared', () => {
  const result = parseTripUpdate({ startDate: null, endDate: null, endLocation: null }, existingTrip());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.startDate, undefined);
    assert.equal(result.value.endDate, undefined);
    assert.equal(result.value.endLocation, undefined);
    assert.equal('startDate' in result.value, true);
    assert.equal('endDate' in result.value, true);
    assert.equal('endLocation' in result.value, true);
  }
});
