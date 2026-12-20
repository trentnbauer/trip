import type { Trip, TripStatus } from './model.ts';
import { parseTripCreate, type ValidationIssue, type ValidationResult } from './validation.ts';

export type TripUpdateInput = Omit<Trip, 'id' | 'createdAt' | 'updatedAt'>;

const STATUSES = new Set<TripStatus>(['draft', 'planned', 'completed', 'archived']);
const ALLOWED_KEYS = new Set(['name', 'status', 'startDate', 'endDate', 'startLocation', 'endLocation', 'preferences']);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function mergePreferences(current: Trip['preferences'], patch: unknown): unknown {
  if (!isRecord(patch)) return patch;
  const merged: Record<string, unknown> = { ...current, ...patch };
  for (const key of ['lunchWindow', 'dinnerWindow'] as const) {
    if (Object.hasOwn(patch, key) && isRecord(patch[key])) {
      merged[key] = { ...current[key], ...patch[key] };
    }
  }
  return merged;
}

/** Validate a partial trip update while keeping IDs and timestamps under server control. */
export function parseTripUpdate(input: unknown, existing: Trip): ValidationResult<TripUpdateInput> {
  if (!isRecord(input)) {
    return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  }
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) issues.push({ path: key, message: 'This field cannot be updated.' });
  }

  const status = input.status === undefined ? existing.status : input.status;
  if (typeof status !== 'string' || !STATUSES.has(status as TripStatus)) {
    issues.push({ path: 'status', message: 'Choose a supported trip status.' });
  }

  const has = (key: string) => Object.hasOwn(input, key);
  const candidate = {
    name: has('name') ? input.name : existing.name,
    startDate: has('startDate') ? (input.startDate === null ? undefined : input.startDate) : existing.startDate,
    endDate: has('endDate') ? (input.endDate === null ? undefined : input.endDate) : existing.endDate,
    startLocation: has('startLocation') ? input.startLocation : existing.startLocation,
    endLocation: has('endLocation') ? (input.endLocation === null ? undefined : input.endLocation) : existing.endLocation,
    preferences: has('preferences') ? mergePreferences(existing.preferences, input.preferences) : existing.preferences,
  };
  const parsed = parseTripCreate(candidate);
  if (!parsed.ok) issues.push(...parsed.issues);
  if (issues.length || !parsed.ok) return { ok: false, issues };
  const value: TripUpdateInput = { ...parsed.value, status: status as TripStatus };
  if (has('startDate') && input.startDate === null) value.startDate = undefined;
  if (has('endDate') && input.endDate === null) value.endDate = undefined;
  if (has('endLocation') && input.endLocation === null) value.endLocation = undefined;
  return { ok: true, value };
}
