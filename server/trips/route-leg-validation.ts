import type { Location, TripDayRouteLeg } from './model.ts';
import type { ValidationIssue, ValidationResult } from './validation.ts';

export type RouteLegInput = Omit<TripDayRouteLeg, 'id' | 'tripDayId'>;
export interface RouteLegsReplaceInput {
  legs: RouteLegInput[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function parseLocation(value: unknown, path: string, issues: ValidationIssue[]): Location | undefined {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Must be a location object.' });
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

/** Validate a complete replacement of a day's ordered route estimates. */
export function parseRouteLegsReplace(input: unknown): ValidationResult<RouteLegsReplaceInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(input)) {
    if (key !== 'legs') issues.push({ path: key, message: 'This field cannot be supplied when replacing route legs.' });
  }
  if (!Array.isArray(input.legs) || input.legs.length > 500) {
    issues.push({ path: 'legs', message: 'Must be an array containing at most 500 route legs.' });
    return { ok: false, issues };
  }

  const legs: RouteLegInput[] = [];
  input.legs.forEach((value, index) => {
    const path = `legs[${index}]`;
    if (!isRecord(value)) {
      issues.push({ path, message: 'Must be a route leg object.' });
      return;
    }
    const allowed = new Set(['order', 'fromStopId', 'toStopId', 'fromLocation', 'toLocation', 'distanceMetres', 'durationSeconds', 'provider', 'calculatedAt', 'geometry', 'tollMetres']);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) issues.push({ path: `${path}.${key}`, message: 'This field is not part of a route leg.' });
    }

    if (!Number.isInteger(value.order) || value.order !== index + 1)
      issues.push({ path: `${path}.order`, message: 'Route leg order must be a contiguous sequence starting at one.' });
    const fromStopId = value.fromStopId === undefined ? undefined : value.fromStopId;
    const toStopId = value.toStopId === undefined ? undefined : value.toStopId;
    for (const [key, id] of [['fromStopId', fromStopId], ['toStopId', toStopId]] as const) {
      if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 500))
        issues.push({ path: `${path}.${key}`, message: 'Must be a non-empty stop ID of at most 500 characters.' });
    }
    if (fromStopId === undefined && toStopId === undefined)
      issues.push({ path, message: 'At least one route endpoint must reference a stop.' });

    const fromLocation = parseLocation(value.fromLocation, `${path}.fromLocation`, issues);
    const toLocation = parseLocation(value.toLocation, `${path}.toLocation`, issues);
    if (typeof value.distanceMetres !== 'number' || !Number.isFinite(value.distanceMetres) || value.distanceMetres < 0)
      issues.push({ path: `${path}.distanceMetres`, message: 'Must be a finite non-negative number.' });
    if (typeof value.durationSeconds !== 'number' || !Number.isFinite(value.durationSeconds) || value.durationSeconds < 0)
      issues.push({ path: `${path}.durationSeconds`, message: 'Must be a finite non-negative number.' });
    const provider = typeof value.provider === 'string' ? value.provider.trim() : '';
    if (!provider || provider.length > 100) issues.push({ path: `${path}.provider`, message: 'Must be between 1 and 100 characters.' });
    if (typeof value.calculatedAt !== 'string' || Number.isNaN(Date.parse(value.calculatedAt)))
      issues.push({ path: `${path}.calculatedAt`, message: 'Must be a valid date-time string.' });
    if (value.geometry !== undefined && (typeof value.geometry !== 'string' || value.geometry.length > 200000))
      issues.push({ path: `${path}.geometry`, message: 'Must be a string of at most 200000 characters.' });
    const tollOk = value.tollMetres === undefined || typeof value.tollMetres === 'number' && Number.isFinite(value.tollMetres) && value.tollMetres >= 0;
    if (!tollOk) issues.push({ path: `${path}.tollMetres`, message: 'Must be a finite non-negative number.' });

    if (fromLocation && toLocation && Number.isInteger(value.order) && value.order === index + 1
      && typeof value.distanceMetres === 'number' && Number.isFinite(value.distanceMetres) && value.distanceMetres >= 0
      && typeof value.durationSeconds === 'number' && Number.isFinite(value.durationSeconds) && value.durationSeconds >= 0
      && provider && provider.length <= 100 && typeof value.calculatedAt === 'string' && !Number.isNaN(Date.parse(value.calculatedAt))
      && (fromStopId === undefined || typeof fromStopId === 'string' && fromStopId.trim().length > 0 && fromStopId.length <= 500)
      && (toStopId === undefined || typeof toStopId === 'string' && toStopId.trim().length > 0 && toStopId.length <= 500)
      && (fromStopId !== undefined || toStopId !== undefined)
      && (value.geometry === undefined || typeof value.geometry === 'string' && value.geometry.length <= 200000) && tollOk) {
      legs.push({
        order: index + 1,
        ...(typeof fromStopId === 'string' ? { fromStopId: fromStopId.trim() } : {}),
        ...(typeof toStopId === 'string' ? { toStopId: toStopId.trim() } : {}),
        fromLocation,
        toLocation,
        distanceMetres: value.distanceMetres,
        durationSeconds: value.durationSeconds,
        provider,
        calculatedAt: value.calculatedAt,
        ...(typeof value.geometry === 'string' ? { geometry: value.geometry } : {}),
        ...(typeof value.tollMetres === 'number' ? { tollMetres: value.tollMetres } : {}),
      });
    }
  });

  if (issues.length) return { ok: false, issues };
  return { ok: true, value: { legs } };
}
