import { tl } from '../../lib/i18n.ts';
import type { AiItinerarySuggestion } from '../providers/contracts.ts';
import type { Place, Trip } from './model.ts';
import { buildDaySchedule, type DaySchedule } from './schedule.ts';
import type { SuggestionRouteVerification } from './route-verification.ts';

export interface SuggestedDaySchedule { dayNumber: number; schedule: DaySchedule }
export interface SuggestionSchedules { days: SuggestedDaySchedule[]; status: 'complete' | 'unavailable'; warnings: string[] }

export function buildSuggestionSchedules(
  startTime: (dayNumber: number) => string,
  defaultVisitDurationMinutes: number,
  trip: Trip,
  suggestion: AiItinerarySuggestion,
  places: Place[],
  routeVerification: SuggestionRouteVerification,
  savedStopDurations: ReadonlyMap<string, number> = new Map(),
  photographyVisitDurationMinutes = defaultVisitDurationMinutes,
): SuggestionSchedules {
  if (routeVerification.status !== 'complete') {
    return { status: 'unavailable', days: [], warnings: [tl('Day schedules are unavailable until every route estimate is complete.')] };
  }
  if (!Number.isInteger(defaultVisitDurationMinutes) || defaultVisitDurationMinutes < 0 || defaultVisitDurationMinutes > 1440) {
    throw new RangeError('Default visit duration must be a whole number between 0 and 1440 minutes.');
  }
  const placeById = new Map(places.map(place => [place.id, place]));
  const routeByDay = new Map(routeVerification.days.map(day => [day.dayNumber, day]));
  const days: SuggestedDaySchedule[] = [];
  const warnings = [tl('New suggested stops use a default visit duration of {minutes} minutes; existing saved stops retain their configured durations.', { minutes: defaultVisitDurationMinutes })];
  if (photographyVisitDurationMinutes !== defaultVisitDurationMinutes) {
    warnings.push(tl('Photography stops use a default visit duration of {minutes} minutes.', { minutes: photographyVisitDurationMinutes }));
  }
  for (const suggestedDay of [...suggestion.days].sort((a, b) => a.dayNumber - b.dayNumber)) {
    const routeDay = routeByDay.get(suggestedDay.dayNumber);
    if (!routeDay) return { status: 'unavailable', days: [], warnings: [tl('Day schedules are unavailable because a suggested day has no route estimate.')] };
    const dayPlaces = suggestedDay.placeIds.map(id => placeById.get(id));
    if (dayPlaces.some(place => !place)) return { status: 'unavailable', days: [], warnings: [tl('Day schedules are unavailable because a suggested place is missing.')] };
    const resolvedPlaces = dayPlaces as Place[];
    const incomingDurations = new Map<string, number>();
    let finalDrivingSeconds = 0;
    for (const segment of routeDay.segments) {
      if (segment.toPlaceId) incomingDurations.set(segment.toPlaceId, segment.durationSeconds);
      else finalDrivingSeconds += segment.durationSeconds;
    }
    const stops = resolvedPlaces.map((place, index) => ({
      association: { order: index + 1 },
      stop: { id: place.id, name: place.name, category: place.category, durationMinutes: savedStopDurations.get(place.id) ?? (place.category === 'photography' ? photographyVisitDurationMinutes : defaultVisitDurationMinutes) },
    }));
    const drivingLegs = resolvedPlaces.map(place => ({ toStopId: place.id, durationSeconds: incomingDurations.get(place.id) ?? 0 }));
    let schedule: DaySchedule;
    try {
      schedule = buildDaySchedule(startTime(suggestedDay.dayNumber), stops, drivingLegs, trip.preferences, finalDrivingSeconds);
    } catch (error) {
      if (error instanceof RangeError && error.message.includes('extends beyond midnight')) {
        return { status: 'unavailable', days: [], warnings: [tl('The suggested day schedule extends past midnight and needs a later start or shorter itinerary.')] };
      }
      throw error;
    }
    for (const warning of schedule.warnings) {
      if (warning.code === 'meal_stop_missing') {
        warnings.push(tl('No {meal} stop was included for day {dayNumber}; the day overlaps the {windowStart}–{windowEnd} meal window.', {
          meal: warning.meal, dayNumber: suggestedDay.dayNumber, windowStart: warning.windowStart, windowEnd: warning.windowEnd,
        }));
      } else if (warning.code === 'meal_window_missed') {
        const place = placeById.get(warning.stopId);
        const meal = place?.category === 'dinner' ? 'dinner' : 'lunch';
        warnings.push(tl('The {meal} stop on day {dayNumber} arrives at {arrivalTime}, outside the {windowStart}–{windowEnd} window.', {
          meal, dayNumber: suggestedDay.dayNumber, arrivalTime: warning.arrivalTime, windowStart: warning.windowStart, windowEnd: warning.windowEnd,
        }));
      } else if (warning.code === 'daily_driving_target_exceeded') {
        warnings.push(tl('Day {dayNumber} exceeds the daily driving target ({actualMinutes} minutes versus {limitMinutes} minutes).', {
          dayNumber: suggestedDay.dayNumber, actualMinutes: warning.actualMinutes, limitMinutes: warning.limitMinutes,
        }));
      }
    }
    days.push({ dayNumber: suggestedDay.dayNumber, schedule });
  }
  return {
    status: 'complete',
    days,
    warnings,
  };
}
