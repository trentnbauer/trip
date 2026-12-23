import type { Location, Stop, StopCategory, StopDetails } from './model.ts';
import type { ValidationIssue, ValidationResult } from './validation.ts';

export type StopCreateInput = Omit<Stop, 'id' | 'origin'>;

const CATEGORIES = new Set<StopCategory>([
  'attraction', 'scenic_lookout', 'beach', 'photography', 'cafe',
  'lunch', 'dinner', 'accommodation', 'fuel', 'rest',
]);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function parseLocation(value: unknown, issues: ValidationIssue[]): Location | undefined {
  if (!isRecord(value)) {
    issues.push({ path: 'location', message: 'Must be an object containing a label and coordinates.' });
    return undefined;
  }
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  const latitude = value.latitude;
  const longitude = value.longitude;
  if (!label || label.length > 300) issues.push({ path: 'location.label', message: 'Must be between 1 and 300 characters.' });
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90)
    issues.push({ path: 'location.latitude', message: 'Must be a finite coordinate between -90 and 90.' });
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)
    issues.push({ path: 'location.longitude', message: 'Must be a finite coordinate between -180 and 180.' });
  if (value.providerPlaceId !== undefined && (typeof value.providerPlaceId !== 'string' || !value.providerPlaceId.trim() || value.providerPlaceId.length > 500))
    issues.push({ path: 'location.providerPlaceId', message: 'Must be a non-empty string of at most 500 characters.' });
  if (!label || label.length > 300 || typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return undefined;
  return {
    label, latitude, longitude,
    ...(typeof value.providerPlaceId === 'string' ? { providerPlaceId: value.providerPlaceId.trim() } : {}),
  };
}

const httpUrl = (value: unknown) => { try { return typeof value === 'string' && value.length <= 2000 && /^https?:$/.test(new URL(value).protocol); } catch { return false; } };
const shortText = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
/** A stop's place details, as the browser copies them from a provider result. Unknown keys are dropped. */
export function parseStopDetails(value: unknown, issues: ValidationIssue[]): StopDetails | undefined {
  if (!isRecord(value) || !isRecord(value.source) || !shortText(value.source.provider, 100)) {
    issues.push({ path: 'details', message: 'Must be an object with a source provider.' });
    return undefined;
  }
  const source = value.source;
  const bad = (path: string) => issues.push({ path: `details.${path}`, message: 'Invalid value.' });
  if (value.address !== undefined && !shortText(value.address, 500)) bad('address');
  if (value.website !== undefined && !httpUrl(value.website)) bad('website');
  if (value.openingHours !== undefined && (!Array.isArray(value.openingHours) || value.openingHours.length > 20 || !value.openingHours.every(h => shortText(h, 300)))) bad('openingHours');
  if (source.providerPlaceId !== undefined && !shortText(source.providerPlaceId, 500)) bad('source.providerPlaceId');
  if (source.verifiedAt !== undefined && (typeof source.verifiedAt !== 'string' || Number.isNaN(Date.parse(source.verifiedAt)))) bad('source.verifiedAt');
  return {
    ...(typeof value.address === 'string' ? { address: value.address.trim() } : {}),
    ...(typeof value.website === 'string' ? { website: value.website } : {}),
    ...(Array.isArray(value.openingHours) ? { openingHours: value.openingHours as string[] } : {}),
    source: {
      provider: (source.provider as string).trim(),
      ...(typeof source.providerPlaceId === 'string' ? { providerPlaceId: source.providerPlaceId } : {}),
      ...(typeof source.verifiedAt === 'string' ? { verifiedAt: source.verifiedAt } : {}),
    },
  };
}

/** Validate a manually-created stop at the network boundary. Generated/imported origins remain server-controlled. */
export function parseStopCreate(input: unknown): ValidationResult<StopCreateInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  const issues: ValidationIssue[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 120) issues.push({ path: 'name', message: 'Must be between 1 and 120 characters.' });
  if (typeof input.category !== 'string' || !CATEGORIES.has(input.category as StopCategory))
    issues.push({ path: 'category', message: 'Choose a supported stop category.' });
  if (!Number.isInteger(input.durationMinutes) || (input.durationMinutes as number) < 0 || (input.durationMinutes as number) > 1440)
    issues.push({ path: 'durationMinutes', message: 'Must be a whole number between 0 and 1440.' });
  const location = parseLocation(input.location, issues);
  if (input.placeId !== undefined && (typeof input.placeId !== 'string' || !input.placeId.trim() || input.placeId.length > 500))
    issues.push({ path: 'placeId', message: 'Must be a non-empty string of at most 500 characters.' });
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 2000))
    issues.push({ path: 'description', message: 'Must be a string of at most 2000 characters.' });
  if (input.notes !== undefined && (typeof input.notes !== 'string' || input.notes.length > 4000))
    issues.push({ path: 'notes', message: 'Must be a string of at most 4000 characters.' });
  if (input.mustArriveBy !== undefined && (typeof input.mustArriveBy !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.mustArriveBy)))
    issues.push({ path: 'mustArriveBy', message: 'Must be a time as HH:mm.' });
  if (input.bookingReference !== undefined && !shortText(input.bookingReference, 100))
    issues.push({ path: 'bookingReference', message: 'Must be between 1 and 100 characters.' });
  const details = input.details === undefined ? undefined : parseStopDetails(input.details, issues);
  if (issues.length || !location || !name || typeof input.category !== 'string' || !CATEGORIES.has(input.category as StopCategory)
    || !Number.isInteger(input.durationMinutes)) return { ok: false, issues };
  return {
    ok: true,
    value: {
      ...(typeof input.placeId === 'string' ? { placeId: input.placeId.trim() } : {}),
      name,
      category: input.category as StopCategory,
      location,
      ...(typeof input.description === 'string' ? { description: input.description } : {}),
      durationMinutes: input.durationMinutes as number,
      ...(typeof input.notes === 'string' ? { notes: input.notes } : {}),
      ...(details ? { details } : {}),
      ...(typeof input.mustArriveBy === 'string' ? { mustArriveBy: input.mustArriveBy } : {}),
      ...(typeof input.bookingReference === 'string' ? { bookingReference: input.bookingReference.trim() } : {}),
    },
  };
}
