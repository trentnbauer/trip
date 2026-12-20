import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES, type Place, type Trip } from './model.ts';
import type { AiItinerarySuggestion } from '../providers/contracts.ts';
import type { SuggestionRouteVerification } from './route-verification.ts';
import { buildSuggestionSchedules } from './suggestion-schedule.ts';

const trip: Trip = {
  id: 'trip-1', name: 'Meal windows', status: 'draft',
  startDate: '2027-03-12', endDate: '2027-03-12',
  startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  preferences: { ...DEFAULT_TRIP_PREFERENCES, dailyDrivingTargetMinutes: 240, dailyDrivingMaxMinutes: 300 },
  createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
};
const place = (id: string, category: Place['category']): Place => ({
  id, name: 'Place ' + id, category,
  location: { label: 'Place ' + id, latitude: -37.81, longitude: 144.91 },
  source: { provider: 'test-places' },
});
function routeFor(place: Place): SuggestionRouteVerification {
  return {
    status: 'complete',
    days: [{
      dayNumber: 1,
      segments: [{
        from: trip.startLocation,
        to: place.location,
        toPlaceId: place.id,
        distanceMetres: 10_000,
        durationSeconds: 180 * 60,
        provider: 'test-router',
        calculatedAt: '2026-12-20T00:00:00.000Z',
        metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
      }],
      totalDistanceMetres: 10_000,
      totalDrivingSeconds: 180 * 60,
      withinDailyMax: true,
    }],
    totalDistanceMetres: 10_000,
    totalDrivingSeconds: 180 * 60,
    withinDailyMax: true,
    warnings: [],
  };
}
const suggestion = (id: string): AiItinerarySuggestion => ({ days: [{ dayNumber: 1, placeIds: [id] }], warnings: [] });

test('surfaces missing meal stops in the AI suggestion warnings', () => {
  const lookout = place('lookout', 'scenic_lookout');
  const schedules = buildSuggestionSchedules('08:00', 45, trip, suggestion(lookout.id), [lookout], routeFor(lookout));
  assert.equal(schedules.status, 'complete');
  assert.ok(schedules.warnings.some(warning => warning.includes('No lunch stop was included for day 1')));
});

test('does not warn for a lunch candidate scheduled inside the lunch window', () => {
  const lunch = place('lunch', 'lunch');
  const schedules = buildSuggestionSchedules('08:00', 45, trip, suggestion(lunch.id), [lunch], routeFor(lunch));
  assert.equal(schedules.status, 'complete');
  assert.ok(!schedules.warnings.some(warning => warning.includes('No lunch stop')));
  assert.ok(!schedules.warnings.some(warning => warning.includes('outside the')));
});
