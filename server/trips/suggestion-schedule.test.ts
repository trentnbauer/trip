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


test('allocates a separate default visit duration to photography stops', () => {
  const photo = place('photo', 'photography');
  const lookout = place('lookout', 'scenic_lookout');
  const suggestion: AiItinerarySuggestion = { days: [{ dayNumber: 1, placeIds: [photo.id, lookout.id] }], warnings: [] };
  const route = routeFor(photo);
  const verification: SuggestionRouteVerification = {
    ...route,
    days: [{
      ...route.days[0],
      segments: [
        ...route.days[0].segments,
        {
          from: photo.location, to: lookout.location, fromPlaceId: photo.id, toPlaceId: lookout.id,
          distanceMetres: 1000, durationSeconds: 300, provider: 'test-router',
          calculatedAt: '2026-12-20T00:00:00.000Z',
          metadata: { provider: 'test-router', retrievedAt: '2026-12-20T00:00:00.000Z' },
        },
      ],
    }],
    totalDistanceMetres: 11_000,
    totalDrivingSeconds: 180 * 60 + 300,
  };
  const result = buildSuggestionSchedules(() => '08:00', 45, trip, suggestion, [photo, lookout], verification, new Map(), 90);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.days[0].schedule.stops.map(stop => stop.visitDurationMinutes), [90, 45]);
});

test('preserves saved photography stop durations over the photography default', () => {
  const photo = place('photo', 'photography');
  const result = buildSuggestionSchedules(() => '08:00', 45, trip, suggestion(photo.id), [photo], routeFor(photo), new Map([[photo.id, 35]]), 90);
  assert.equal(result.status, 'complete');
  assert.equal(result.days[0].schedule.stops[0].visitDurationMinutes, 35);
});

test('surfaces missing meal stops in the AI suggestion warnings', () => {
  const lookout = place('lookout', 'scenic_lookout');
  const schedules = buildSuggestionSchedules(() => '08:00', 45, trip, suggestion(lookout.id), [lookout], routeFor(lookout));
  assert.equal(schedules.status, 'complete');
  assert.ok(schedules.warnings.some(warning => warning.includes('No lunch stop was included for day 1')));
});

test('does not warn for a lunch candidate scheduled inside the lunch window', () => {
  const lunch = place('lunch', 'lunch');
  const schedules = buildSuggestionSchedules(() => '08:00', 45, trip, suggestion(lunch.id), [lunch], routeFor(lunch));
  assert.equal(schedules.status, 'complete');
  assert.ok(!schedules.warnings.some(warning => warning.includes('No lunch stop')));
  assert.ok(!schedules.warnings.some(warning => warning.includes('outside the')));
});

test('a new lunch takes 1 hour and a new dinner 1.5, whatever the default visit is', () => {
  for (const [category, minutes] of [['lunch', 60], ['dinner', 90]] as const) {
    const meal = place(category, category);
    const [day] = buildSuggestionSchedules(() => '09:00', 45, trip, suggestion(category), [meal], routeFor(meal)).days;
    assert.equal(day.schedule.stops[0].visitDurationMinutes, minutes);
  }
});
