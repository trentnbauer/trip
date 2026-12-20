import type { TripDayStop } from './model.ts';

/**
 * Reorder the stop associations for one trip day.
 * The requested list must contain every current stop exactly once.
 * Existing association metadata, including the user's locked flag, is preserved.
 */
export function reorderTripDayStops(
  current: readonly TripDayStop[],
  orderedStopIds: readonly string[],
): TripDayStop[] {
  const existingIds = current.map(item => item.stopId);
  if (existingIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('Every trip-day stop must have a non-empty stop ID.');
  }
  if (new Set(existingIds).size !== existingIds.length) {
    throw new TypeError('A trip day cannot contain the same stop more than once.');
  }
  if (orderedStopIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('Every requested stop ID must be a non-empty string.');
  }
  if (new Set(orderedStopIds).size !== orderedStopIds.length) {
    throw new TypeError('The requested order contains duplicate stop IDs.');
  }
  if (orderedStopIds.length !== existingIds.length
    || orderedStopIds.some(id => !existingIds.includes(id))) {
    throw new RangeError('The requested order must contain every current stop exactly once.');
  }

  const byStopId = new Map(current.map(item => [item.stopId, item]));
  return orderedStopIds.map((stopId, index) => ({
    ...byStopId.get(stopId)!,
    order: index + 1,
  }));
}
