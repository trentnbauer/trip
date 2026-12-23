import { DEFAULT_TRIP_PREFERENCES } from './model.ts';
import type { Location, RoadSurfacePreference, TripInterest, TripPreferences } from './model.ts';

export interface TripCreateInput {
  name: string; startDate?: string; endDate?: string;
  startLocation: Location; endLocation?: Location; preferences: TripPreferences;
}
export interface ValidationIssue { path: string; message: string }
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

const ROAD_SURFACES = new Set<RoadSurfacePreference>(['any', 'sealed_preferred', 'sealed_only', 'unsealed_preferred']);
const INTERESTS = new Set<TripInterest>(['scenic', 'coastal', 'photography', 'food', 'history', 'nature', 'architecture', 'wildlife']);
const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const isDate = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
  && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
const isTime = (value: unknown): value is string => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const boundedString = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

function parseLocation(value: unknown, path: string, issues: ValidationIssue[]): Location | undefined {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Must be an object containing a label and coordinates.' });
    return undefined;
  }
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  const latitude = value.latitude, longitude = value.longitude;
  if (!label || label.length > 300) issues.push({ path: `${path}.label`, message: 'Must be between 1 and 300 characters.' });
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90)
    issues.push({ path: `${path}.latitude`, message: 'Must be a finite coordinate between -90 and 90.' });
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)
    issues.push({ path: `${path}.longitude`, message: 'Must be a finite coordinate between -180 and 180.' });
  if (value.providerPlaceId !== undefined && !boundedString(value.providerPlaceId, 500))
    issues.push({ path: `${path}.providerPlaceId`, message: 'Must be a non-empty string of at most 500 characters.' });
  if (!label || label.length > 300 || typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return undefined;
  return { label, latitude, longitude, ...(typeof value.providerPlaceId === 'string' ? { providerPlaceId: value.providerPlaceId.trim() } : {}) };
}
function parseStringList(value: unknown, path: string, issues: ValidationIssue[]): string[] {
  if (!Array.isArray(value)) { issues.push({ path, message: 'Must be a list of strings.' }); return []; }
  if (value.length > 50) issues.push({ path, message: 'Must contain no more than 50 items.' });
  return value.slice(0, 50).flatMap((item, index) => {
    if (!boundedString(item, 200)) { issues.push({ path: `${path}[${index}]`, message: 'Must be a non-empty string of at most 200 characters.' }); return []; }
    return [item.trim()];
  });
}
function parsePreferences(value: unknown, issues: ValidationIssue[]): TripPreferences {
  if (value === undefined) return structuredClone(DEFAULT_TRIP_PREFERENCES);
  if (!isRecord(value)) { issues.push({ path: 'preferences', message: 'Must be an object.' }); return structuredClone(DEFAULT_TRIP_PREFERENCES); }
  const target = value.dailyDrivingTargetMinutes ?? DEFAULT_TRIP_PREFERENCES.dailyDrivingTargetMinutes;
  const max = value.dailyDrivingMaxMinutes ?? DEFAULT_TRIP_PREFERENCES.dailyDrivingMaxMinutes;
  if (!Number.isInteger(target) || (target as number) < 0 || (target as number) > 1440)
    issues.push({ path: 'preferences.dailyDrivingTargetMinutes', message: 'Must be a whole number between 0 and 1440.' });
  if (!Number.isInteger(max) || (max as number) < 0 || (max as number) > 1440)
    issues.push({ path: 'preferences.dailyDrivingMaxMinutes', message: 'Must be a whole number between 0 and 1440.' });
  if (Number.isInteger(target) && Number.isInteger(max) && (target as number) > (max as number))
    issues.push({ path: 'preferences.dailyDrivingTargetMinutes', message: 'Must not exceed the daily driving maximum.' });
  const maxLeg = value.maxLegMinutes ?? undefined;
  if (maxLeg !== undefined && (!Number.isInteger(maxLeg) || (maxLeg as number) < 1 || (maxLeg as number) > 1440))
    issues.push({ path: 'preferences.maxLegMinutes', message: 'Must be a whole number between 1 and 1440.' });
  const roadSurface = value.roadSurface ?? DEFAULT_TRIP_PREFERENCES.roadSurface;
  if (typeof roadSurface !== 'string' || !ROAD_SURFACES.has(roadSurface as RoadSurfacePreference))
    issues.push({ path: 'preferences.roadSurface', message: 'Choose a supported road surface preference.' });
  const rawInterests = value.interests ?? [], interests: TripInterest[] = [];
  if (!Array.isArray(rawInterests)) issues.push({ path: 'preferences.interests', message: 'Must be a list.' });
  else {
    if (rawInterests.length > INTERESTS.size) issues.push({ path: 'preferences.interests', message: 'Contains too many interests.' });
    for (const [index, interest] of rawInterests.entries()) {
      if (typeof interest !== 'string' || !INTERESTS.has(interest as TripInterest))
        issues.push({ path: `preferences.interests[${index}]`, message: 'Choose a supported interest.' });
      else if (!interests.includes(interest as TripInterest)) interests.push(interest as TripInterest);
    }
  }
  const parseWindow = (window: unknown, path: string, fallback: { start: string; end: string }) => {
    if (!isRecord(window) || !isTime(window.start) || !isTime(window.end) || window.start >= window.end) {
      issues.push({ path, message: 'Must have valid 24-hour start and end times, with start before end.' });
      return { ...fallback };
    }
    return { start: window.start, end: window.end };
  };
  const timeZone = value.timeZone ?? undefined;
  const knownZone = (zone: unknown) => { try { return typeof zone === 'string' && zone.length <= 64 && !!new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return false; } };
  if (timeZone !== undefined && timeZone !== '' && !knownZone(timeZone))
    issues.push({ path: 'preferences.timeZone', message: 'Choose a supported time zone.' });
  return {
    ...(timeZone && knownZone(timeZone) ? { timeZone: new Intl.DateTimeFormat('en', { timeZone: timeZone as string }).resolvedOptions().timeZone } : {}),
    dailyDrivingTargetMinutes: Number.isInteger(target) ? target as number : DEFAULT_TRIP_PREFERENCES.dailyDrivingTargetMinutes,
    dailyDrivingMaxMinutes: Number.isInteger(max) ? max as number : DEFAULT_TRIP_PREFERENCES.dailyDrivingMaxMinutes,
    ...(Number.isInteger(maxLeg) ? { maxLegMinutes: maxLeg as number } : {}),
    roadSurface: ROAD_SURFACES.has(roadSurface as RoadSurfacePreference) ? roadSurface as RoadSurfacePreference : DEFAULT_TRIP_PREFERENCES.roadSurface,
    interests,
    exclusions: value.exclusions === undefined ? [] : parseStringList(value.exclusions, 'preferences.exclusions', issues),
    requiredStops: value.requiredStops === undefined ? [] : parseStringList(value.requiredStops, 'preferences.requiredStops', issues),
    lunchWindow: parseWindow(value.lunchWindow ?? DEFAULT_TRIP_PREFERENCES.lunchWindow, 'preferences.lunchWindow', DEFAULT_TRIP_PREFERENCES.lunchWindow),
    dinnerWindow: parseWindow(value.dinnerWindow ?? DEFAULT_TRIP_PREFERENCES.dinnerWindow, 'preferences.dinnerWindow', DEFAULT_TRIP_PREFERENCES.dinnerWindow),
  };
}

/** Validate untrusted JSON at the API boundary; never trusts AI-generated or provider-supplied objects. */
export function parseTripCreate(input: unknown): ValidationResult<TripCreateInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  const issues: ValidationIssue[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 120) issues.push({ path: 'name', message: 'Must be between 1 and 120 characters.' });
  if (input.startDate !== undefined && !isDate(input.startDate)) issues.push({ path: 'startDate', message: 'Must be a real calendar date in YYYY-MM-DD format.' });
  if (input.endDate !== undefined && !isDate(input.endDate)) issues.push({ path: 'endDate', message: 'Must be a real calendar date in YYYY-MM-DD format.' });
  if (isDate(input.startDate) && isDate(input.endDate) && input.endDate < input.startDate)
    issues.push({ path: 'endDate', message: 'Must be on or after the start date.' });
  const startLocation = parseLocation(input.startLocation, 'startLocation', issues);
  const endLocation = input.endLocation === undefined ? undefined : parseLocation(input.endLocation, 'endLocation', issues);
  const preferences = parsePreferences(input.preferences, issues);
  if (issues.length || !startLocation || !name) return { ok: false, issues };
  return { ok: true, value: {
    name, ...(isDate(input.startDate) ? { startDate: input.startDate } : {}),
    ...(isDate(input.endDate) ? { endDate: input.endDate } : {}),
    startLocation, ...(endLocation ? { endLocation } : {}), preferences,
  } };
}
