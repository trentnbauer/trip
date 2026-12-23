import type { Location, TripDay } from './model.ts';
import type { ValidationIssue, ValidationResult } from './validation.ts';

export type TripDayCreateInput = Omit<TripDay, 'id' | 'tripId'>;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isDate = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
  && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

/** A 24-hour HH:mm time. */
export const isTime = (value: unknown): value is string => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

function parseLocation(value: unknown, path: string, issues: ValidationIssue[]): Location | undefined {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Must be an object containing a label and coordinates.' });
    return undefined;
  }
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  const latitude = value.latitude;
  const longitude = value.longitude;
  if (!label || label.length > 300) issues.push({ path: `${path}.label`, message: 'Must be between 1 and 300 characters.' });
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90)
    issues.push({ path: `${path}.latitude`, message: 'Must be a finite coordinate between -90 and 90.' });
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)
    issues.push({ path: `${path}.longitude`, message: 'Must be a finite coordinate between -180 and 180.' });
  if (value.providerPlaceId !== undefined && (typeof value.providerPlaceId !== 'string' || !value.providerPlaceId.trim() || value.providerPlaceId.length > 500))
    issues.push({ path: `${path}.providerPlaceId`, message: 'Must be a non-empty string of at most 500 characters.' });
  if (!label || label.length > 300 || typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return undefined;
  return {
    label, latitude, longitude,
    ...(typeof value.providerPlaceId === 'string' ? { providerPlaceId: value.providerPlaceId.trim() } : {}),
  };
}

/** Validate a new trip day. The owning trip ID is supplied by the route, not the request body. */
export function parseTripDayCreate(input: unknown): ValidationResult<TripDayCreateInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  const issues: ValidationIssue[] = [];
  if (!Number.isInteger(input.dayNumber) || (input.dayNumber as number) < 1 || (input.dayNumber as number) > 366)
    issues.push({ path: 'dayNumber', message: 'Must be a whole number between 1 and 366.' });
  if (input.date !== undefined && !isDate(input.date))
    issues.push({ path: 'date', message: 'Must be a real calendar date in YYYY-MM-DD format.' });
  if (input.startTime !== undefined && !isTime(input.startTime))
    issues.push({ path: 'startTime', message: 'Must be a 24-hour time in HH:mm format.' });
  if (input.arriveTime !== undefined && !isTime(input.arriveTime))
    issues.push({ path: 'arriveTime', message: 'Must be a 24-hour time in HH:mm format.' });
  if (input.startTime !== undefined && input.arriveTime !== undefined)
    issues.push({ path: 'arriveTime', message: 'A day has a start time or an arrival time, not both.' });
  const startLocation = input.startLocation === undefined ? undefined : parseLocation(input.startLocation, 'startLocation', issues);
  const endLocation = input.endLocation === undefined ? undefined : parseLocation(input.endLocation, 'endLocation', issues);
  const notes = input.notes === undefined ? '' : input.notes;
  if (typeof notes !== 'string' || notes.length > 4000)
    issues.push({ path: 'notes', message: 'Must be a string of at most 4000 characters.' });
  if (issues.length || !Number.isInteger(input.dayNumber) || typeof notes !== 'string')
    return { ok: false, issues };
  return {
    ok: true,
    value: {
      dayNumber: input.dayNumber as number,
      ...(isDate(input.date) ? { date: input.date } : {}),
      ...(isTime(input.startTime) ? { startTime: input.startTime } : {}),
      ...(isTime(input.arriveTime) ? { arriveTime: input.arriveTime } : {}),
      ...(startLocation ? { startLocation } : {}),
      ...(endLocation ? { endLocation } : {}),
      notes,
    },
  };
}
