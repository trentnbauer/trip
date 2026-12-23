import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES } from './model.ts';
import { buildDaySchedule, type ScheduleStopInput } from './schedule.ts';

const stops = (): ScheduleStopInput[] => [
  {
    association: { order: 2 },
    stop: { id: 'lunch', name: 'Example lunch', category: 'lunch', durationMinutes: 45 },
  },
  {
    association: { order: 1 },
    stop: { id: 'lookout', name: 'Example lookout', category: 'scenic_lookout', durationMinutes: 30 },
  },
  {
    association: { order: 3 },
    stop: { id: 'dinner', name: 'Example dinner', category: 'attraction', durationMinutes: 60 },
  },
];

const preferences = {
  ...DEFAULT_TRIP_PREFERENCES,
  dailyDrivingTargetMinutes: 240,
  dailyDrivingMaxMinutes: 300,
};

test('calculates ordered arrival and departure times from route durations', () => {
  const schedule = buildDaySchedule('08:00', stops(), [
    { toStopId: 'dinner', durationSeconds: 3600 },
    { toStopId: 'lookout', durationSeconds: 1800 },
    { toStopId: 'lunch', durationSeconds: 7200 },
  ], preferences);
  assert.deepEqual(schedule.stops.map(stop => [stop.stopId, stop.arrivalTime, stop.departureTime]), [
    ['lookout', '08:30', '09:00'],
    ['lunch', '11:00', '11:45'],
    ['dinner', '12:45', '13:45'],
  ]);
  assert.equal(schedule.totalDrivingMinutes, 210);
  assert.equal(schedule.totalStopMinutes, 135);
  assert.equal(schedule.finishTime, '13:45');
  assert.deepEqual(schedule.warnings, []);
});

test('flags meal stops that arrive outside their configured windows', () => {
  const schedule = buildDaySchedule('08:00', stops().slice(0, 2), [
    { toStopId: 'lookout', durationSeconds: 1800 },
    { toStopId: 'lunch', durationSeconds: 1800 },
  ], preferences);
  assert.deepEqual(schedule.warnings, [{
    code: 'meal_window_missed',
    stopId: 'lunch',
    arrivalTime: '09:30',
    windowStart: '11:00',
    windowEnd: '14:00',
  }]);
});

test('warns when driving exceeds the target and maximum', () => {
  const schedule = buildDaySchedule('00:00', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 301 * 60 },
  ], preferences);
  assert.deepEqual(schedule.warnings.map(warning => warning.code), [
    'daily_driving_target_exceeded', 'daily_driving_maximum_exceeded',
  ]);
});

test('rounds each partial driving minute up', () => {
  const schedule = buildDaySchedule('08:00', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 61 },
  ], preferences);
  assert.equal(schedule.stops[0].drivingMinutesFromPrevious, 2);
  assert.equal(schedule.totalDrivingMinutes, 2);
});

test('rejects missing, duplicate and unknown driving-leg references', () => {
  const oneStop = stops().filter(item => item.stop.id === 'lookout');
  const twoStops = stops().filter(item => item.stop.id === 'lookout' || item.stop.id === 'lunch');
  assert.throws(() => buildDaySchedule('08:00', oneStop, [], preferences), /exactly one driving leg/i);
  assert.throws(() => buildDaySchedule('08:00', twoStops, [
    { toStopId: 'lookout', durationSeconds: 10 },
    { toStopId: 'lookout', durationSeconds: 20 },
  ], preferences), /reference each scheduled stop exactly once/i);
  assert.throws(() => buildDaySchedule('08:00', oneStop, [
    { toStopId: 'unknown', durationSeconds: 10 },
  ], preferences), /reference each scheduled stop exactly once/i);
});

test('rejects invalid times, durations and stop ordering', () => {
  assert.throws(() => buildDaySchedule('8am', [], [], preferences), /HH:mm/i);
  const badDuration = stops().filter(item => item.stop.id === 'lookout');
  badDuration[0].stop.durationMinutes = -1;
  assert.throws(() => buildDaySchedule('08:00', badDuration, [
    { toStopId: 'lookout', durationSeconds: 60 },
  ], preferences), /visit durations/i);
  const duplicateOrder = stops().slice(0, 2);
  duplicateOrder[1].association = { order: duplicateOrder[0].association.order };
  assert.throws(() => buildDaySchedule('08:00', duplicateOrder, [
    { toStopId: 'lunch', durationSeconds: 60 },
    { toStopId: 'lookout', durationSeconds: 60 },
  ], preferences), /duplicate stop order/i);
});

test('rejects a schedule that extends past midnight', () => {
  assert.throws(() => buildDaySchedule('23:30', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 3600 },
  ], preferences), /extends beyond midnight/i);
});

test('returns an empty schedule when a day has no stops', () => {
  const schedule = buildDaySchedule('08:00', [], [], preferences);
  assert.equal(schedule.startTime, '08:00');
  assert.equal(schedule.finishTime, '08:00');
  assert.equal(schedule.totalDrivingMinutes, 0);
  assert.equal(schedule.totalStopMinutes, 0);
  assert.deepEqual(schedule.stops, []);
  assert.deepEqual(schedule.warnings, []);
});

test('includes the final return journey in finish time and daily driving totals', () => {
  const schedule = buildDaySchedule('08:00', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 1800 },
  ], preferences, 3600);
  assert.equal(schedule.stops[0].arrivalTime, '08:30');
  assert.equal(schedule.stops[0].departureTime, '09:00');
  assert.equal(schedule.totalDrivingMinutes, 90);
  assert.equal(schedule.finishTime, '10:00');
});

test('warns when a day overlaps the lunch window but contains no lunch stop', () => {
  const schedule = buildDaySchedule('08:00', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 180 * 60 },
  ], preferences);
  assert.deepEqual(schedule.warnings, [{
    code: 'meal_stop_missing',
    meal: 'lunch',
    windowStart: '11:00',
    windowEnd: '14:00',
  }]);
});

test('warns when a day overlaps the dinner window but contains no dinner stop', () => {
  const dinnerOnlyPreferences = { ...preferences, lunchWindow: { start: '11:00', end: '13:00' } };
  const schedule = buildDaySchedule('13:00', stops().filter(item => item.stop.id === 'lookout'), [
    { toStopId: 'lookout', durationSeconds: 240 * 60 },
  ], dinnerOnlyPreferences);
  assert.deepEqual(schedule.warnings, [{
    code: 'meal_stop_missing',
    meal: 'dinner',
    windowStart: '17:00',
    windowEnd: '20:00',
  }]);
});

test('a café counts as a meal when the visit is long enough and at mealtime', () => {
  const preferences = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
  const missing = (startTime: string, minutes = 45) => buildDaySchedule(startTime, [
    { association: { order: 1 }, stop: { id: 'cafe', name: 'Café', category: 'cafe', durationMinutes: minutes } },
    { association: { order: 2 }, stop: { id: 'walk', name: 'Walk', category: 'attraction', durationMinutes: 180 } },
  ], [{ toStopId: 'cafe', durationSeconds: 0 }, { toStopId: 'walk', durationSeconds: 0 }], preferences).warnings.filter(w => w.code === 'meal_stop_missing').length;
  assert.equal(missing('12:00'), 0);
  assert.equal(missing('09:00'), 1, 'a morning coffee is not lunch');
  assert.equal(missing('11:02', 30), 1, 'nor is a quick coffee at the start of lunchtime');
});
