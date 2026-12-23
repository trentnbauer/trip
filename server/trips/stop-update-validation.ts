import type { Stop } from './model.ts';
import { parseStopCreate, type ValidationIssue, type ValidationResult } from './stop-validation.ts';

export type StopUpdateInput = Omit<Stop, 'id' | 'origin'>;
const ALLOWED_KEYS = new Set(['placeId', 'name', 'category', 'location', 'description', 'durationMinutes', 'notes', 'details', 'mustArriveBy', 'bookingReference']);
const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Validate partial stop edits while preserving server-controlled ID and origin fields. */
export function parseStopUpdate(input: unknown, existing: Stop): ValidationResult<StopUpdateInput> {
  if (!isRecord(input)) {
    return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  }
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) issues.push({ path: key, message: 'This field cannot be updated.' });
  }
  const has = (key: string) => Object.hasOwn(input, key);
  const parsed = parseStopCreate({
    placeId: has('placeId') ? (input.placeId === null ? undefined : input.placeId) : existing.placeId,
    name: has('name') ? input.name : existing.name,
    category: has('category') ? input.category : existing.category,
    location: has('location') ? input.location : existing.location,
    description: has('description') ? (input.description === null ? undefined : input.description) : existing.description,
    durationMinutes: has('durationMinutes') ? input.durationMinutes : existing.durationMinutes,
    notes: has('notes') ? (input.notes === null ? undefined : input.notes) : existing.notes,
    details: has('details') ? (input.details === null ? undefined : input.details) : existing.details,
    mustArriveBy: has('mustArriveBy') ? (input.mustArriveBy === null ? undefined : input.mustArriveBy) : existing.mustArriveBy,
    bookingReference: has('bookingReference') ? (input.bookingReference === null ? undefined : input.bookingReference) : existing.bookingReference,
  });
  if (!parsed.ok) issues.push(...parsed.issues);
  if (issues.length || !parsed.ok) return { ok: false, issues };
  const value: StopUpdateInput = { ...parsed.value };
  if (has('placeId') && input.placeId === null) value.placeId = undefined;
  if (has('description') && input.description === null) value.description = undefined;
  if (has('notes') && input.notes === null) value.notes = undefined;
  if (has('details') && input.details === null) value.details = undefined;
  if (has('mustArriveBy') && input.mustArriveBy === null) value.mustArriveBy = undefined;
  if (has('bookingReference') && input.bookingReference === null) value.bookingReference = undefined;
  return { ok: true, value };
}
