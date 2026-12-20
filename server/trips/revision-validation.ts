import type { ValidationIssue, ValidationResult } from './validation.ts';

export interface RevisionCreateInput {
  reason?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Validate the optional reason for an explicitly requested revision snapshot. */
export function parseRevisionCreate(input: unknown): ValidationResult<RevisionCreateInput> {
  if (!isRecord(input)) {
    return { ok: false, issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] };
  }
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(input)) {
    if (key !== 'reason') issues.push({ path: key, message: 'This field cannot be supplied when creating a revision.' });
  }
  if (input.reason !== undefined && (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 200)) {
    issues.push({ path: 'reason', message: 'Must be between 1 and 200 characters when supplied.' });
  }
  if (issues.length) return { ok: false, issues };
  return {
    ok: true,
    value: typeof input.reason === 'string' ? { reason: input.reason.trim() } : {},
  };
}
