import { tl } from '../../lib/i18n.ts';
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
interface OpeningRule { days: Set<number>; intervals: Array<[number, number]> }
const DAY_INDEX: Record<string, number> = { Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6, Su: 0 };

function parseDaySpec(value: string): Set<number> | undefined {
  const days = new Set<number>();
  for (const part of value.split(',')) {
    const range = part.trim().split('-');
    if (range.length > 2 || !range.every(day => Object.hasOwn(DAY_INDEX, day))) return undefined;
    const start = DAY_INDEX[range[0]];
    const end = DAY_INDEX[range[range.length - 1]];
    if (range.length === 1) days.add(start);
    else {
      let current = start;
      for (let count = 0; count < 7; count++) {
        days.add(current);
        if (current === end) break;
        current = (current + 1) % 7;
      }
      if (!days.has(end)) return undefined;
    }
  }
  return days.size ? days : undefined;
}

function parseClock(value: string, allowEndOfDay = false): number | undefined {
  if (allowEndOfDay && value === '24:00') return 1440;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return undefined;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function parseIntervals(value: string): Array<[number, number]> | undefined {
  if (value === 'off' || value === 'closed') return [];
  if (value === 'open' || value === '24/7') return [[0, 1440]];
  const intervals: Array<[number, number]> = [];
  for (const item of value.split(',')) {
    const range = item.trim().split('-');
    if (range.length !== 2) return undefined;
    const start = parseClock(range[0]);
    const end = parseClock(range[1], true);
    if (start === undefined || end === undefined || start === end) return undefined;
    intervals.push([start, end < start ? end + 1440 : end]);
  }
  return intervals.length ? intervals : undefined;
}

function parseOpeningHours(value: string): OpeningRule[] | undefined {
  const input = value.trim();
  if (!input) return undefined;
  if (input === '24/7') return [{ days: new Set([0, 1, 2, 3, 4, 5, 6]), intervals: [[0, 1440]] }];
  const rules: OpeningRule[] = [];
  for (const clause of input.split(';')) {
    const clean = clause.trim();
    if (!clean) return undefined;
    const firstSpace = clean.indexOf(' ');
    let days = new Set([0, 1, 2, 3, 4, 5, 6]);
    let hours = clean;
    if (firstSpace > 0) {
      const parsedDays = parseDaySpec(clean.slice(0, firstSpace));
      if (!parsedDays) return undefined;
      days = parsedDays;
      hours = clean.slice(firstSpace + 1).trim();
    }
    const intervals = parseIntervals(hours);
    if (!intervals) return undefined;
    rules.push({ days, intervals });
  }
  return rules.length ? rules : undefined;
}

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
  const parsed = parseClock(value, true);
  return parsed;
}

function assess(hours: string, weekday: number, arrival: string, departure: string): 'open' | 'closed' | 'unknown' {
  const rules = parseOpeningHours(hours);
  const arrivalMinutes = minutes(arrival);
  const departureMinutes = minutes(departure);
  if (!rules || arrivalMinutes === undefined || departureMinutes === undefined || departureMinutes < arrivalMinutes) return 'unknown';
  const previousWeekday = (weekday + 6) % 7;
  const currentDayRules = rules.filter(rule => rule.days.has(weekday));
  const previousDayOvernightRules = rules.filter(rule => rule.days.has(previousWeekday))
    .map(rule => ({ ...rule, intervals: rule.intervals.filter(([, end]) => end > 1440) }));
  const currentDayOpen = currentDayRules.some(rule => rule.intervals.some(([start, end]) =>
    arrivalMinutes >= start && arrivalMinutes < end && departureMinutes <= end));
  const previousDayOpen = previousDayOvernightRules.some(rule => rule.intervals.some(([start, end]) =>
    arrivalMinutes + 1440 >= start && arrivalMinutes + 1440 < end && departureMinutes + 1440 <= end));
  return currentDayOpen || previousDayOpen ? 'open' : 'closed';
}

/** Checks scheduled visits against the supported subset of OSM opening_hours syntax. Unsupported syntax stays unknown. */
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
    const weekday = parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date
      ? parsedDate.getUTCDay() : undefined;
    for (const scheduledStop of schedule.stops) {
      const place = placeById.get(scheduledStop.stopId);
      if (!place) continue;
      const openingHours = place.openingHours?.join('; ');
      let status: OpeningHoursStatus = 'unknown';
      let reason: OpeningHoursCheck['reason'] = 'missing_hours';
      if (!date || weekday === undefined) reason = 'missing_date';
      else if (!openingHours) reason = 'missing_hours';
      else {
        status = assess(openingHours, weekday, scheduledStop.arrivalTime, scheduledStop.departureTime);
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
