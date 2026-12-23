import { tl } from '../../lib/i18n.ts';
import '../../web/hours.js';
import type { Place, Trip, TripDay } from './model.ts';
import type { AiItinerarySuggestion } from '../providers/contracts.ts';
import type { SuggestedDaySchedule } from './suggestion-schedule.ts';

export type OpeningHoursStatus = 'open' | 'closed' | 'unknown';
export interface OpeningHoursCheck {
  placeId: string;
  placeName: string;
  dayNumber: number;
  date?: string;
  arrivalTime: string;
  departureTime: string;
  status: OpeningHoursStatus;
  reason: 'within_hours' | 'outside_hours' | 'missing_hours' | 'missing_date' | 'unsupported_format';
  sourceProvider: string;
  openingHours?: string;
}
export interface SuggestionOpeningHoursResult {
  status: 'complete' | 'unavailable';
  checks: OpeningHoursCheck[];
  warnings: string[];
}
// The page checks stops with the same code.
const openTimes = (globalThis as unknown as { openTimes: (openingHours: string[] | undefined, date: string | undefined) => Array<[number, number]> | undefined }).openTimes;

export function dateForDay(trip: Trip, days: TripDay[], dayNumber: number): string | undefined {
  const saved = days.find(day => day.dayNumber === dayNumber)?.date;
  if (saved) return saved;
  if (!trip.startDate) return undefined;
  const date = new Date(trip.startDate + 'T00:00:00.000Z');
  if (Number.isNaN(date.getTime())) return undefined;
  date.setUTCDate(date.getUTCDate() + dayNumber - 1);
  return date.toISOString().slice(0, 10);
}

function minutes(value: string): number | undefined {
  if (!/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value)) return undefined;
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}

function assess(hours: string[], date: string, arrival: string, departure: string): OpeningHoursStatus {
  const open = openTimes(hours, date), arrive = minutes(arrival), leave = minutes(departure);
  if (!open || arrive === undefined || leave === undefined || leave < arrive) return 'unknown';
  return open.some(([from, to]) => arrive >= from && arrive < to && leave <= to) ? 'open' : 'closed';
}

/** Checks scheduled visits against the OSM opening_hours syntax web/hours.js reads. Anything else stays unknown. */
export function assessSuggestionOpeningHours(
  trip: Trip,
  tripDays: TripDay[],
  suggestion: AiItinerarySuggestion,
  places: Place[],
  schedules: SuggestedDaySchedule[],
): SuggestionOpeningHoursResult {
  const placeById = new Map(places.map(place => [place.id, place]));
  const scheduleByDay = new Map(schedules.map(day => [day.dayNumber, day.schedule]));
  const checks: OpeningHoursCheck[] = [];
  const warnings: string[] = [];
  let undated = false;
  for (const day of suggestion.days) {
    const schedule = scheduleByDay.get(day.dayNumber);
    if (!schedule) continue;
    const date = dateForDay(trip, tripDays, day.dayNumber);
    const parsedDate = date ? new Date(date + 'T00:00:00.000Z') : undefined;
    const valid = parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
    for (const scheduledStop of schedule.stops) {
      const place = placeById.get(scheduledStop.stopId);
      if (!place) continue;
      const openingHours = place.openingHours?.join('; ');
      let status: OpeningHoursStatus = 'unknown';
      let reason: OpeningHoursCheck['reason'] = 'missing_hours';
      if (!date || !valid) reason = 'missing_date';
      else if (!openingHours) reason = 'missing_hours';
      else {
        status = assess(place.openingHours!, date, scheduledStop.arrivalTime, scheduledStop.departureTime);
        reason = status === 'open' ? 'within_hours' : status === 'closed' ? 'outside_hours' : 'unsupported_format';
      }
      checks.push({
        placeId: place.id, placeName: place.name, dayNumber: day.dayNumber,
        ...(date ? { date } : {}),
        arrivalTime: scheduledStop.arrivalTime, departureTime: scheduledStop.departureTime,
        status, reason, sourceProvider: place.source.provider,
        ...(openingHours ? { openingHours } : {}),
      });
      if (status === 'closed') warnings.push(tl('The planned visit to {placeName} on day {dayNumber} falls outside its published opening hours.', { placeName: place.name, dayNumber: day.dayNumber }));
      else if (reason === 'missing_date') undated = true;
      else if (status === 'unknown') warnings.push(tl('Opening hours for {placeName} could not be checked ({reason}).', {
        placeName: place.name, reason: reason === 'missing_hours' ? 'no hours supplied' : 'unsupported hours format',
      }));
    }
  }
  if (undated) warnings.push(tl('Opening hours weren’t checked, because the trip has no dates.'));
  return { status: 'complete', checks, warnings };
}
