import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES } from './model.ts';
import { parseTripCreate } from './validation.ts';

const validInput = () => ({
  name: 'Coastal weekend', startDate: '2027-03-12', endDate: '2027-03-14',
  startLocation: { label: 'Example town', latitude: -37.8, longitude: 144.9 },
  preferences: { interests: ['coastal', 'photography'], roadSurface: 'sealed_preferred' },
});

test('parses a valid trip and supplies safe planning defaults', () => {
  const result = parseTripCreate(validInput());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.name, 'Coastal weekend');
  assert.deepEqual(result.value.preferences, { ...structuredClone(DEFAULT_TRIP_PREFERENCES), interests: ['coastal', 'photography'] });
});
test('rejects non-object bodies, arrays and objects with custom prototypes', () => {
  assert.equal(parseTripCreate(null).ok, false);
  assert.equal(parseTripCreate([]).ok, false);
  assert.equal(parseTripCreate(Object.assign(Object.create({ inherited: true }), validInput())).ok, false);
});
test('rejects impossible dates and an end date before the start date', () => {
  const impossible = validInput(); impossible.startDate = '2027-02-30';
  assert.equal(parseTripCreate(impossible).ok, false);
  const reversed = validInput(); reversed.endDate = '2027-03-01';
  const result = parseTripCreate(reversed);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.issues.some(issue => issue.path === 'endDate'));
});
test('validates coordinates and daily driving constraints', () => {
  const input: any = validInput();
  input.startLocation.latitude = 91;
  input.preferences = { dailyDrivingTargetMinutes: 400, dailyDrivingMaxMinutes: 300 };
  const result = parseTripCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'startLocation.latitude'));
    assert.ok(result.issues.some(issue => issue.path === 'preferences.dailyDrivingTargetMinutes'));
  }
});
test('rejects unsupported interests, malformed meal windows and oversized lists', () => {
  const input: any = validInput();
  input.preferences = {
    interests: ['underwater_caving'], exclusions: Array.from({ length: 51 }, (_, i) => `item ${i}`),
    lunchWindow: { start: '14:00', end: '11:00' },
  };
  const result = parseTripCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'preferences.interests[0]'));
    assert.ok(result.issues.some(issue => issue.path === 'preferences.exclusions'));
    assert.ok(result.issues.some(issue => issue.path === 'preferences.lunchWindow'));
  }
});
test('trims user-entered names and location labels', () => {
  const input: any = validInput(); input.name = '  A short trip  '; input.startLocation.label = '  Example region  ';
  const result = parseTripCreate(input);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.name, 'A short trip');
    assert.equal(result.value.startLocation.label, 'Example region');
  }
});
