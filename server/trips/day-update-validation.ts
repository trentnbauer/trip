import type { TripDay } from './model.ts';
import { parseTripDayCreate, type ValidationIssue, type ValidationResult } from './day-validation.ts';

export type TripDayUpdateInput = Omit<TripDay, 'id' | 'tripId'>;

const ALLOWED_KEYS = new Set(['dayNumber', 'date', 'startTime', 'arriveTime', 'startLocation', 'endLocation', 'notes']);
const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Validate a partial trip-day update; the owning trip and day IDs remain server-controlled. */
export function parseTripDayUpdate(input: unknown, existing: TripDay): ValidationResult<TripDayUpdateInput> {
  if (!isRecord(input)) {
    return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  }
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) issues.push({ path: key, message: 'This field cannot be updated.' });
  }
  const has = (key: string) => Object.hasOwn(input, key);
  // Setting one of the two times takes the place of the other. Without an arrival time, the day keeps leaving when it did.
  const arriveTime = has('arriveTime') ? input.arriveTime ?? undefined : has('startTime') && input.startTime !== null ? undefined : existing.arriveTime;
  const parsed = parseTripDayCreate({
    dayNumber: has('dayNumber') ? input.dayNumber : existing.dayNumber,
    date: has('date') ? (input.date === null ? undefined : input.date) : existing.date,
    startTime: has('startTime') ? (input.startTime === null ? undefined : input.startTime) : arriveTime === undefined ? existing.startTime : undefined,
    arriveTime,
    startLocation: has('startLocation') ? (input.startLocation === null ? undefined : input.startLocation) : existing.startLocation,
    endLocation: has('endLocation') ? (input.endLocation === null ? undefined : input.endLocation) : existing.endLocation,
    notes: has('notes') ? input.notes : existing.notes,
  });
  if (!parsed.ok) issues.push(...parsed.issues);
  if (issues.length || !parsed.ok) return { ok: false, issues };
  const value: TripDayUpdateInput = { ...parsed.value };
  if (has('date') && input.date === null) value.date = undefined;
  value.startTime = parsed.value.startTime;
  value.arriveTime = parsed.value.arriveTime;
  if (has('startLocation') && input.startLocation === null) value.startLocation = undefined;
  if (has('endLocation') && input.endLocation === null) value.endLocation = undefined;
  return { ok: true, value };
}
