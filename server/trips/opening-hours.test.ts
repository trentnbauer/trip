import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES, type Place, type Trip } from './model.ts';
import { assessSuggestionOpeningHours } from './opening-hours.ts';
import type { SuggestedDaySchedule } from './suggestion-schedule.ts';
import type { AiItinerarySuggestion } from '../providers/contracts.ts';

const trip: Trip = {
  id: 'trip-1', name: 'Test', status: 'draft', startDate: '2027-03-12',
  startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  preferences: { ...DEFAULT_TRIP_PREFERENCES },
  createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
};
const suggestion: AiItinerarySuggestion = { days: [{ dayNumber: 1, placeIds: ['open', 'closed', 'unknown', 'missing'] }], warnings: [] };
const makePlace = (id: string, openingHours?: string[]): Place => ({
  id, name: id, category: 'attraction',
  location: { label: id, latitude: -37.81, longitude: 144.91 },
  ...(openingHours ? { openingHours } : {}),
  source: { provider: 'test-places' },
});
const schedule: SuggestedDaySchedule[] = [{
  dayNumber: 1,
  schedule: {
    startTime: '09:00', finishTime: '10:30', totalDrivingMinutes: 0, totalStopMinutes: 120, warnings: [],
    stops: ['open', 'closed', 'unknown', 'missing'].map((stopId, index) => ({
      stopId, name: stopId, order: index + 1, drivingMinutesFromPrevious: 0,
      arrivalTime: '10:00', departureTime: '10:30', visitDurationMinutes: 30,
    })),
  },
}];

test('checks basic weekly opening-hours rules against the whole planned visit', () => {
  const places = [
    makePlace('open', ['Mo-Fr 09:00-12:00,13:00-18:00; Sa 10:00-16:00; Su off']),
    makePlace('closed', ['Fr 11:00-12:00']),
    makePlace('unknown', ['Mo-Fr sunrise-sunset']),
    makePlace('missing'),
  ];
  const result = assessSuggestionOpeningHours(trip, [], suggestion, places, schedule);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.checks.map(check => [check.placeId, check.status, check.reason]), [
    ['open', 'open', 'within_hours'],
    ['closed', 'closed', 'outside_hours'],
    ['unknown', 'unknown', 'unsupported_format'],
    ['missing', 'unknown', 'missing_hours'],
  ]);
  assert.equal(result.warnings.length, 3);
});

test('a day off after the usual hours is closed', () => {
  const result = assessSuggestionOpeningHours(trip, [], suggestion, [makePlace('open', ['Mo-Su 09:00-17:00; Fr off'])], schedule);
  assert.equal(result.checks[0].status, 'closed');
});

test('recognises opening hours that continue past midnight from the previous day', () => {
  const saturdayTrip: Trip = { ...trip, startDate: '2027-03-12' };
  const result = assessSuggestionOpeningHours(
    saturdayTrip,
    [],
    { days: [{ dayNumber: 2, placeIds: ['overnight'] }], warnings: [] },
    [makePlace('overnight', ['Fr 22:00-02:00'])],
    [{
      dayNumber: 2,
      schedule: {
        startTime: '00:30', finishTime: '01:30', totalDrivingMinutes: 0, totalStopMinutes: 30, warnings: [],
        stops: [{
          stopId: 'overnight', name: 'overnight', order: 1, drivingMinutesFromPrevious: 0,
          arrivalTime: '01:00', departureTime: '01:30', visitDurationMinutes: 30,
        }],
      },
    }],
  );
  assert.equal(result.checks[0].date, '2027-03-13');
  assert.equal(result.checks[0].status, 'open');
  assert.equal(result.checks[0].reason, 'within_hours');
});

test('supports overnight opening ranges that apply every day', () => {
  const result = assessSuggestionOpeningHours(
    trip,
    [],
    { days: [{ dayNumber: 1, placeIds: ['overnight'] }], warnings: [] },
    [makePlace('overnight', ['Mo-Su 22:00-02:00'])],
    [{
      dayNumber: 1,
      schedule: {
        startTime: '00:30', finishTime: '01:30', totalDrivingMinutes: 0, totalStopMinutes: 30, warnings: [],
        stops: [{
          stopId: 'overnight', name: 'overnight', order: 1, drivingMinutesFromPrevious: 0,
          arrivalTime: '01:00', departureTime: '01:30', visitDurationMinutes: 30,
        }],
      },
    }],
  );
  assert.equal(result.checks[0].status, 'open');
});

test('uses a saved day date in preference to the trip start date', () => {
  const result = assessSuggestionOpeningHours(trip, [{
    id: 'day-1', tripId: trip.id, dayNumber: 1, date: '2027-03-13', notes: '',
  }], { days: [{ dayNumber: 1, placeIds: ['open'] }], warnings: [] }, [
    makePlace('open', ['Sa 10:00-11:00']),
  ], [{
    dayNumber: 1,
    schedule: { startTime: '09:00', finishTime: '10:30', totalDrivingMinutes: 0, totalStopMinutes: 30, warnings: [],
      stops: [{ stopId: 'open', name: 'open', order: 1, drivingMinutesFromPrevious: 0, arrivalTime: '10:00', departureTime: '10:30', visitDurationMinutes: 30 }] },
  }]);
  assert.equal(result.checks[0].date, '2027-03-13');
  assert.equal(result.checks[0].status, 'open');
});

test('does not claim opening hours were checked when a trip date is missing', () => {
  const noDate: Trip = { ...trip };
  delete noDate.startDate;
  const result = assessSuggestionOpeningHours(noDate, [], { days: [{ dayNumber: 1, placeIds: ['open'] }], warnings: [] }, [
    makePlace('open', ['Mo-Su 00:00-24:00']),
  ], schedule);
  assert.equal(result.checks[0].status, 'unknown');
  assert.equal(result.checks[0].reason, 'missing_date');
});
