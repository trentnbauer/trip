import type { TripSnapshot } from './model.ts';

export type TripDistanceSource = 'recorded_track' | 'odometer' | 'planned_route' | 'unknown';
export interface TripCompletionInput {
  completedAt?: string;
  actualStartedAt?: string;
  actualEndedAt?: string;
  startOdometer?: number;
  endOdometer?: number;
  odometerUnit?: 'km' | 'mi';
  trackDistanceMetres?: number;
}
export interface TripCompletionOutcome {
  tripId: string;
  completedAt: string;
  actualStartedAt?: string;
  actualEndedAt?: string;
  distanceMetres?: number;
  distanceSource: TripDistanceSource;
  /** The reading at the end, kept to offer it to Garage. */
  endOdometer?: number;
  odometerUnit?: 'km' | 'mi';
  stops: Array<{ tripDayId: string; stopId: string; outcome: 'visited' | 'skipped'; visitedAt?: string }>;
}
const validTime = (value: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const validDistance = (value: number): boolean => Number.isFinite(value) && value >= 0;

/** Builds an immutable actual-outcome record without changing the planned itinerary snapshot. */
export function buildTripCompletionOutcome(snapshot: TripSnapshot, input: TripCompletionInput = {}, now = new Date()): TripCompletionOutcome {
  if (!snapshot?.trip?.id || !Array.isArray(snapshot.days)) throw new TypeError('A valid trip snapshot is required.');
  const completedAt = input.completedAt ?? now.toISOString();
  if (!validTime(completedAt)) throw new RangeError('Completion time must be a valid ISO 8601 timestamp.');
  if (input.actualStartedAt && !validTime(input.actualStartedAt)) throw new RangeError('Actual start time must be a valid ISO 8601 timestamp.');
  if (input.actualEndedAt && !validTime(input.actualEndedAt)) throw new RangeError('Actual end time must be a valid ISO 8601 timestamp.');
  if (input.actualStartedAt && input.actualEndedAt && Date.parse(input.actualEndedAt) < Date.parse(input.actualStartedAt)) {
    throw new RangeError('Actual end time cannot be before actual start time.');
  }
  if (input.trackDistanceMetres !== undefined && !validDistance(input.trackDistanceMetres)) {
    throw new RangeError('Recorded track distance must be a non-negative number.');
  }
  const hasStart = input.startOdometer !== undefined, hasEnd = input.endOdometer !== undefined;
  if (hasStart !== hasEnd) throw new RangeError('Both start and end odometer readings are required.');
  if (hasStart && (!validDistance(input.startOdometer!) || !validDistance(input.endOdometer!))) {
    throw new RangeError('Odometer readings must be non-negative numbers.');
  }
  if (hasStart && input.endOdometer! < input.startOdometer!) throw new RangeError('End odometer reading cannot be lower than start reading.');
  if (hasStart && input.odometerUnit !== 'km' && input.odometerUnit !== 'mi') {
    throw new RangeError('Odometer unit must be km or mi.');
  }

  const plannedDistance = snapshot.days.reduce((total, day) =>
    total + day.routeLegs.reduce((sum, leg) => sum + (validDistance(leg.distanceMetres) ? leg.distanceMetres : 0), 0), 0);
  let distanceMetres: number | undefined;
  let distanceSource: TripDistanceSource = 'unknown';
  if (input.trackDistanceMetres !== undefined) {
    distanceMetres = input.trackDistanceMetres;
    distanceSource = 'recorded_track';
  } else if (hasStart && hasEnd) {
    const factor = input.odometerUnit === 'mi' ? 1609.344 : 1000;
    distanceMetres = (input.endOdometer! - input.startOdometer!) * factor;
    distanceSource = 'odometer';
  } else if (plannedDistance > 0) {
    distanceMetres = plannedDistance;
    distanceSource = 'planned_route';
  }

  const stops = snapshot.days.flatMap(day => day.stops.map(({ association, stop }) => ({
    tripDayId: day.day.id,
    stopId: stop.id,
    outcome: association.visitedAt ? 'visited' as const : 'skipped' as const,
    ...(association.visitedAt ? { visitedAt: association.visitedAt } : {}),
  })));
  return {
    tripId: snapshot.trip.id, completedAt,
    ...(input.actualStartedAt ? { actualStartedAt: input.actualStartedAt } : {}),
    ...(input.actualEndedAt ? { actualEndedAt: input.actualEndedAt } : {}),
    ...(distanceMetres !== undefined ? { distanceMetres } : {}),
    ...(hasEnd ? { endOdometer: input.endOdometer, odometerUnit: input.odometerUnit } : {}),
    distanceSource, stops,
  };
}
