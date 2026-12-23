import type { AiItineraryRequest, AiItinerarySuggestion } from './contracts.ts';
import type { ValidationIssue, ValidationResult } from '../trips/validation.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function tripDayLimit(request: AiItineraryRequest, issues: ValidationIssue[]): number {
  const { startDate, endDate } = request.trip;
  if (startDate === undefined || endDate === undefined) return 366;
  if (!isDate(startDate)) issues.push({ path: 'request.trip.startDate', message: 'Must be a real calendar date.' });
  if (!isDate(endDate)) issues.push({ path: 'request.trip.endDate', message: 'Must be a real calendar date.' });
  if (!isDate(startDate) || !isDate(endDate)) return 0;
  const difference = Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`);
  if (difference < 0) {
    issues.push({ path: 'request.trip.endDate', message: 'Must not be before the trip start date.' });
    return 0;
  }
  return Math.floor(difference / 86_400_000) + 1;
}

/**
 * Checks untrusted AI output against the real place candidates and the user's locked itinerary positions.
 * Route feasibility and opening hours must still be checked by the routing/places layers.
 */
export function validateAiItinerarySuggestion(
  request: AiItineraryRequest,
  input: unknown,
): ValidationResult<AiItinerarySuggestion> {
  const issues: ValidationIssue[] = [];
  const maxDays = tripDayLimit(request, issues);
  const candidates = new Set<string>();

  if (!Array.isArray(request.candidates)) {
    issues.push({ path: 'request.candidates', message: 'Must be an array of real place candidates.' });
  } else {
    request.candidates.forEach((candidate, index) => {
      if (!candidate || typeof candidate.placeId !== 'string' || !candidate.placeId.trim()) {
        issues.push({ path: `request.candidates[${index}].placeId`, message: 'Must reference a real place candidate.' });
        return;
      }
      if (candidates.has(candidate.placeId)) {
        issues.push({ path: `request.candidates[${index}].placeId`, message: 'Candidate place IDs must be unique.' });
      }
      candidates.add(candidate.placeId);
      if (candidate.place?.id !== candidate.placeId) {
        issues.push({ path: `request.candidates[${index}].place.id`, message: 'Must match the candidate place ID.' });
      }
    });
  }

  const required = new Set<string>();
  if (!Array.isArray(request.requiredPlaceIds)) {
    issues.push({ path: 'request.requiredPlaceIds', message: 'Must be an array of candidate place IDs.' });
  } else {
    request.requiredPlaceIds.forEach((id, index) => {
      if (typeof id !== 'string' || !candidates.has(id)) {
        issues.push({ path: `request.requiredPlaceIds[${index}]`, message: 'Must reference a supplied place candidate.' });
      } else if (required.has(id)) {
        issues.push({ path: `request.requiredPlaceIds[${index}]`, message: 'Required place IDs must be unique.' });
      } else required.add(id);
    });
  }

  const locked: Array<{ placeId: string; dayNumber: number; order: number }> = [];
  const lockedIds = new Set<string>();
  const lockedPositions = new Set<string>();
  if (!Array.isArray(request.lockedStops)) {
    issues.push({ path: 'request.lockedStops', message: 'Must describe the day and order of each locked stop.' });
  } else {
    request.lockedStops.forEach((stop, index) => {
      if (!stop || typeof stop.placeId !== 'string' || !candidates.has(stop.placeId)) {
        issues.push({ path: `request.lockedStops[${index}].placeId`, message: 'Must reference a supplied place candidate.' });
        return;
      }
      if (!Number.isInteger(stop.dayNumber) || stop.dayNumber < 1 || stop.dayNumber > maxDays) {
        issues.push({ path: `request.lockedStops[${index}].dayNumber`, message: 'Must be within the trip date range.' });
      }
      if (!Number.isInteger(stop.order) || stop.order < 1) {
        issues.push({ path: `request.lockedStops[${index}].order`, message: 'Must be a positive whole-number position.' });
      }
      const position = `${stop.dayNumber}:${stop.order}`;
      if (lockedIds.has(stop.placeId)) {
        issues.push({ path: `request.lockedStops[${index}].placeId`, message: 'Locked place IDs must be unique.' });
      }
      if (lockedPositions.has(position)) {
        issues.push({ path: `request.lockedStops[${index}]`, message: 'Only one locked stop can occupy a day position.' });
      }
      lockedIds.add(stop.placeId);
      lockedPositions.add(position);
      locked.push(stop);
    });
  }

  if (!isRecord(input)) {
    return { ok: false, issues: [...issues, { path: '', message: 'AI suggestion must be a plain JSON object.' }] };
  }
  for (const key of Object.keys(input)) {
    if (key !== 'days' && key !== 'warnings') {
      issues.push({ path: key, message: 'This field is not part of an AI itinerary suggestion.' });
    }
  }
  if (!Array.isArray(input.days) || input.days.length > maxDays) {
    issues.push({ path: 'days', message: 'Must be an array with no more days than the trip date range.' });
  }
  if (!Array.isArray(input.warnings) || input.warnings.length > 100
    || input.warnings.some(warning => typeof warning !== 'string' || warning.length > 500)) {
    issues.push({ path: 'warnings', message: 'Must be an array of at most 100 warning strings, each no longer than 500 characters.' });
  }

  const suggestedDays = new Map<number, string[]>();
  const seenDayNumbers = new Set<number>();
  const seenPlaceIds = new Set<string>();
  if (Array.isArray(input.days)) {
    input.days.forEach((day, dayIndex) => {
      const path = `days[${dayIndex}]`;
      if (!isRecord(day)) {
        issues.push({ path, message: 'Must be an object.' });
        return;
      }
      for (const key of Object.keys(day)) {
        if (key !== 'dayNumber' && key !== 'placeIds' && key !== 'stayMinutes' && key !== 'rationale') {
          issues.push({ path: `${path}.${key}`, message: 'This field is not part of a suggested day.' });
        }
      }
      const dayNumber = day.dayNumber;
      if (!Number.isInteger(dayNumber) || (dayNumber as number) < 1 || (dayNumber as number) > maxDays) {
        issues.push({ path: `${path}.dayNumber`, message: 'Must be within the trip date range.' });
      } else if (seenDayNumbers.has(dayNumber as number)) {
        issues.push({ path: `${path}.dayNumber`, message: 'Day numbers must be unique.' });
      } else seenDayNumbers.add(dayNumber as number);

      if (day.rationale !== undefined && (typeof day.rationale !== 'string' || day.rationale.length > 1000)) {
        issues.push({ path: `${path}.rationale`, message: 'Must be a string of at most 1000 characters.' });
      }
      if (!Array.isArray(day.placeIds)) {
        issues.push({ path: `${path}.placeIds`, message: 'Must be an ordered array of candidate place IDs.' });
        return;
      }
      const local = new Set<string>();
      for (const [placeIndex, placeId] of day.placeIds.entries()) {
        const placePath = `${path}.placeIds[${placeIndex}]`;
        if (typeof placeId !== 'string' || !candidates.has(placeId)) {
          issues.push({ path: placePath, message: 'Must reference a supplied real place candidate.' });
          continue;
        }
        if (local.has(placeId) || seenPlaceIds.has(placeId)) {
          issues.push({ path: placePath, message: 'A place may appear only once in the itinerary.' });
        }
        local.add(placeId);
        seenPlaceIds.add(placeId);
      }
      if (Number.isInteger(dayNumber)) suggestedDays.set(dayNumber as number, day.placeIds as string[]);
    });
  }

  if (Array.isArray(input.days) && isDate(request.trip.startDate) && isDate(request.trip.endDate)) {
    const missingDays = Array.from({ length: maxDays }, (_, index) => index + 1)
      .filter(dayNumber => !seenDayNumbers.has(dayNumber));
    if (missingDays.length) {
      issues.push({ path: 'days', message: 'Must include an entry for every calendar day in the trip; missing day numbers: ' + missingDays.join(', ') + '.' });
    }
  }

  for (const placeId of required) {
    if (!seenPlaceIds.has(placeId)) issues.push({ path: 'days', message: `Required place ${placeId} is missing from the suggestion.` });
  }
  for (const dayNumber of new Set(locked.map(stop => stop.dayNumber))) {
    const placeIds = suggestedDays.get(dayNumber) ?? [];
    const positions = locked.filter(stop => stop.dayNumber === dayNumber).sort((a, b) => a.order - b.order).map(stop => placeIds.indexOf(stop.placeId));
    if (positions.some((position, index) => position < 0 || (index > 0 && position < positions[index - 1]))) {
      issues.push({ path: 'days', message: `The kept places on day ${dayNumber} must all stay, in the same order.` });
    }
  }

  if (issues.length) return { ok: false, issues };
  return { ok: true, value: input as unknown as AiItinerarySuggestion };
}

/**
 * Leaves out the parts of an answer that can't be used, so that one slip doesn't lose the rest: places that aren't
 * candidates or come twice, days the trip doesn't have, and fields nobody asked for. Days left out are empty ones.
 * An answer with no real place among those it names is left as it is, for validation to refuse.
 */
function dropUnusable(request: AiItineraryRequest, input: Record<string, unknown> & { days: Array<Record<string, unknown> & { placeIds: unknown[] }> }): Record<string, unknown> & { days: Array<Record<string, unknown> & { placeIds: unknown[] }> } {
  const known = new Set<unknown>(request.candidates.map(candidate => candidate.placeId)), named = input.days.flatMap(day => day.placeIds);
  if (named.length && !named.some(id => known.has(id))) return input;
  const dated = request.trip.startDate && request.trip.endDate ? tripDayLimit(request, []) : 0, used = new Set<unknown>();
  const days = new Map<number, Record<string, unknown> & { placeIds: unknown[] }>();
  // An answer about one day needs no number on it.
  const single = input.days.length === 1 && (request.dayCount === 1 || dated === 1);
  for (const { dayNumber: given, placeIds, stayMinutes, rationale } of input.days) {
    const dayNumber = single ? 1 : Number(given);
    if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > (dated || 366)) continue;
    const day = days.get(dayNumber) ?? { dayNumber, placeIds: [] };
    for (const id of placeIds) if (known.has(id) && !used.has(id)) { used.add(id); day.placeIds.push(id); }
    if (isRecord(stayMinutes)) day.stayMinutes = { ...(day.stayMinutes as object | undefined), ...stayMinutes };
    if (typeof rationale === 'string') day.rationale = rationale.slice(0, 1000);
    days.set(dayNumber, day);
  }
  for (let n = 1; n <= dated; n++) if (!days.has(n)) days.set(n, { dayNumber: n, placeIds: [] });
  return {
    days: [...days.values()].sort((a, b) => (a.dayNumber as number) - (b.dayNumber as number)),
    warnings: (Array.isArray(input.warnings) ? input.warnings : []).filter(warning => typeof warning === 'string').slice(0, 100).map(warning => warning.slice(0, 500)),
  };
}

/**
 * Puts back what the app already knows and models often drop: saved stops on their own day in their own order, and
 * places that must be visited. What can't be used is dropped. Everything else is left for validation to judge.
 */
export function restoreKeptStops(request: AiItineraryRequest, input: unknown): unknown {
  if (!isRecord(input) || !Array.isArray(input.days)) return input;
  // A day the answer stopped in the middle of has no places yet.
  const whole = input.days.filter(day => isRecord(day) && Array.isArray(day.placeIds));
  if (input.days.length && !whole.length) return input;
  const usable = dropUnusable(request, { ...input, days: whole });
  const days = usable.days.map(({ stayMinutes, ...day }) => ({
    ...day,
    ...(isRecord(stayMinutes) ? { stayMinutes: Object.fromEntries(Object.entries(stayMinutes)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= 10 && entry[1] <= 720)
      .map(([id, minutes]) => [id, Math.round(minutes)])) } : {}),
  }) as Record<string, unknown> & { placeIds: unknown[] });
  const dayFor = (dayNumber: number) => {
    let day = days.find(item => (item as Record<string, unknown>).dayNumber === dayNumber);
    if (!day) days.push(day = { dayNumber, placeIds: [] });
    return day;
  };
  for (const dayNumber of new Set(request.lockedStops.map(stop => stop.dayNumber))) {
    const kept = request.lockedStops.filter(stop => stop.dayNumber === dayNumber).sort((a, b) => a.order - b.order).map(stop => stop.placeId);
    const day = dayFor(dayNumber);
    if (day.placeIds.filter(id => kept.includes(id as string)).join('\n') === kept.join('\n')) continue;
    for (const other of days) other.placeIds = other.placeIds.filter(id => !kept.includes(id as string));
    day.placeIds = [...kept, ...day.placeIds];
  }
  const planned = new Set(days.flatMap(day => day.placeIds));
  const missing = request.requiredPlaceIds.filter(id => !planned.has(id));
  if (missing.length) { const day = dayFor(request.flexibleDay ?? 1); day.placeIds = [...day.placeIds, ...missing]; }
  return { ...usable, days };
}
