import { tl } from '../../lib/i18n.ts';
import type { AiItinerarySuggestion } from '../providers/contracts.ts';
import type { Place, Trip, TripDay } from './model.ts';
import { dateForDay } from './opening-hours.ts';
import type { SuggestedDaySchedule } from './suggestion-schedule.ts';

/** When the sun crosses `h` degrees above the horizon on `date` (YYYY-MM-DD) at a place: [morning, evening], or null if it never does. Same sunrise equation as the planner's stop details. */
export function sunCrossing(date: string, lat: number, lon: number, h: number): [Date, Date] | null {
  const r = Math.PI / 180, [y, m, d] = date.split('-').map(Number);
  const n = Math.round(Date.UTC(y, m - 1, d, 12) / 864e5 + 2440587.5 - 2451545), j = n - lon / 360;
  const M = (357.5291 + 0.98560028 * j) % 360, C = 1.9148 * Math.sin(M * r) + 0.02 * Math.sin(2 * M * r) + 0.0003 * Math.sin(3 * M * r);
  const lam = (M + C + 180 + 102.9372) % 360, transit = 2451545 + j + 0.0053 * Math.sin(M * r) - 0.0069 * Math.sin(2 * lam * r);
  const dec = Math.asin(Math.sin(lam * r) * Math.sin(23.4397 * r));
  const cw = (Math.sin(h * r) - Math.sin(lat * r) * Math.sin(dec)) / (Math.cos(lat * r) * Math.cos(dec));
  if (Math.abs(cw) > 1) return null;
  const w = Math.acos(cw) / r / 360, toDate = (jd: number) => new Date((jd - 2440587.5) * 864e5);
  return [toDate(transit - w), toDate(transit + w)];
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Warns about suggested photography stops that miss both golden hours (the sun between the horizon and 6° up).
 * shortcut: schedule times are read in the server's time zone (TZ), since trips have no time zone yet; use the trip's once they do.
 */
export function goldenHourWarnings(
  trip: Trip, tripDays: TripDay[], suggestion: AiItinerarySuggestion, places: Place[], schedules: SuggestedDaySchedule[], timeZone?: string,
): string[] {
  const placeById = new Map(places.map(place => [place.id, place]));
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) });
  const local = (at: Date) => clock.format(at);
  const warnings: string[] = [];
  for (const { dayNumber, schedule } of schedules) {
    const date = dateForDay(trip, tripDays, dayNumber);
    if (!date) continue;
    for (const stop of schedule.stops) {
      const place = placeById.get(stop.stopId);
      if (place?.category !== 'photography' || !suggestion.days.some(day => day.dayNumber === dayNumber && day.placeIds.includes(place.id))) continue;
      const sun = sunCrossing(date, place.location.latitude, place.location.longitude, -0.833);
      const gold = sunCrossing(date, place.location.latitude, place.location.longitude, 6);
      if (!sun || !gold) continue;
      const [rise, morningEnd, eveningStart, set] = [sun[0], gold[0], gold[1], sun[1]].map(local);
      const from = minutes(stop.arrivalTime), to = minutes(stop.departureTime);
      const overlaps = (start: string, end: string) => from <= minutes(end) && to >= minutes(start);
      if (overlaps(rise, morningEnd) || overlaps(eveningStart, set)) continue;
      warnings.push(tl('{placeName} on day {dayNumber} is visited at {arrivalTime}, outside the golden hours there ({rise}–{morningEnd} and {eveningStart}–{set}).', {
        placeName: place.name, dayNumber, arrivalTime: stop.arrivalTime, rise, morningEnd, eveningStart, set,
      }));
    }
  }
  return warnings;
}
