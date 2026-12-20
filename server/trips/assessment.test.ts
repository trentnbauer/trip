import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES } from './model.ts';
import { assessDayPlan } from './assessment.ts';

const preferences = { ...DEFAULT_TRIP_PREFERENCES, dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300 };

test('assesses a day within its driving target', () => {
  const result = assessDayPlan(preferences, [{ durationSeconds: 3600 }, { durationSeconds: 1800 }], [{ durationMinutes: 45 }, { durationMinutes: 30 }]);
  assert.equal(result.feasible, true);
  assert.equal(result.drivingMinutes, 90);
  assert.equal(result.stopMinutes, 75);
  assert.deepEqual(result.warnings, []);
});

test('warns when driving exceeds the target but remains within the maximum', () => {
  const result = assessDayPlan(preferences, [{ durationSeconds: 181 * 60 }], []);
  assert.equal(result.feasible, true);
  assert.equal(result.drivingMinutes, 181);
  assert.deepEqual(result.warnings.map(warning => warning.code), ['above_daily_target']);
});

test('marks a day infeasible when driving exceeds the configured maximum', () => {
  const result = assessDayPlan(preferences, [{ durationSeconds: 301 * 60 }], []);
  assert.equal(result.feasible, false);
  assert.deepEqual(result.warnings.map(warning => warning.code), ['above_daily_target', 'above_daily_maximum']);
});

test('rounds partial driving minutes up rather than understating the estimate', () => {
  const result = assessDayPlan(preferences, [{ durationSeconds: 61 }], []);
  assert.equal(result.drivingMinutes, 2);
});

test('reports invalid route and stop durations without treating them as valid time', () => {
  const result = assessDayPlan(preferences, [{ durationSeconds: -1 }, { durationSeconds: Number.NaN }], [{ durationMinutes: -5 }, { durationMinutes: 20.5 }]);
  assert.equal(result.feasible, false);
  assert.equal(result.drivingMinutes, 0);
  assert.equal(result.stopMinutes, 0);
  assert.deepEqual(result.warnings.map(warning => warning.code), [
    'invalid_driving_duration', 'invalid_driving_duration', 'invalid_stop_duration', 'invalid_stop_duration',
  ]);
});
