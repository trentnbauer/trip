import { isProviderResponse, routeAsNearAsPossible, type RouteOptions, type RoutingProvider } from '../providers/contracts.ts';
import type { Location, TripDayRouteLeg } from './model.ts';
import type { TripStore } from './store.ts';

export const STRAIGHT_LINE = 'straight-line';
export const STRAIGHT_LINE_SPEED = 60 / 3.6; // metres per second: a rough 60 km/h, labelled as an estimate in the UI

/** Great-circle distance in metres. */
export function straightLineMetres(a: Location, b: Location): number {
  const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Close enough that there is no drive between them. */
export const samePlace = (a: Location, b: Location) => Math.abs(a.latitude - b.latitude) < 1e-6 && Math.abs(a.longitude - b.longitude) < 1e-6;

/**
 * The points a day drives through: where it starts, its stops in order, and where it ends.
 * Start: the day's own start, else the trip start on the first day, else where the previous day finished.
 * End: the day's own end, else on the last day the trip's destination, or the trip start for a loop.
 */
export function dayPoints(store: TripStore, tripId: string, dayId: string): Array<{ location: Location; stopId?: string }> {
  const trip = store.get(tripId);
  const days = store.listDays(tripId).sort((a, b) => a.dayNumber - b.dayNumber);
  const index = days.findIndex(d => d.id === dayId);
  if (!trip || index < 0) throw new RangeError('Trip day does not exist.');
  const day = days[index];
  const stops = store.listDayStops(dayId).sort((a, b) => a.association.order - b.association.order).map(s => s.stop);

  let start = day.startLocation;
  for (let i = index - 1; !start && i >= 0; i--) {
    const previous = days[i];
    const last = store.listDayStops(previous.id).sort((a, b) => b.association.order - a.association.order)[0];
    start = previous.endLocation ?? last?.stop.location;
  }
  start ??= trip.startLocation;
  const end = day.endLocation ?? (index === days.length - 1 ? trip.endLocation ?? trip.startLocation : undefined);
  return [{ location: start }, ...stops.map(s => ({ location: s.location, stopId: s.id })), ...(end ? [{ location: end }] : [])];
}

type Drive = Pick<TripDayRouteLeg, 'distanceMetres' | 'durationSeconds' | 'provider' | 'calculatedAt' | 'geometry' | 'tollMetres'>;
/** The drive between two places, or a straight line when the routing service can't answer. */
export async function driveBetween(from: Location, to: Location, options: RouteOptions, routing?: RoutingProvider): Promise<Drive> {
  if (routing) {
    try {
      const response: unknown = await routeAsNearAsPossible(routing, from, to, options);
      const r = isProviderResponse(response) ? response.data as Drive : undefined;
      if (r && Number.isFinite(r.distanceMetres) && r.distanceMetres >= 0 && Number.isFinite(r.durationSeconds) && r.durationSeconds >= 0 && r.provider && !Number.isNaN(Date.parse(r.calculatedAt))) return r;
    } catch { /* falls back to a straight line below */ }
  }
  const distanceMetres = Math.round(straightLineMetres(from, to));
  return { distanceMetres, durationSeconds: Math.round(distanceMetres / STRAIGHT_LINE_SPEED), provider: STRAIGHT_LINE, calculatedAt: new Date().toISOString() };
}

/**
 * Works out a day's legs through its points and saves them. Throws a RangeError when the day doesn't exist.
 * A day with no stops still has a leg when it has an end to reach, so an empty last day keeps the drive to the destination.
 * Legs the routing service can't answer fall back to straight lines, so totals always show; `fallback` says how many.
 */
export async function refreshDayRouteLegs(store: TripStore, tripId: string, dayId: string, routing?: RoutingProvider, avoidTolls = true): Promise<{ routeLegs: TripDayRouteLeg[]; fallback: number }> {
  const points = dayPoints(store, tripId, dayId);
  const roadSurface = store.get(tripId)!.preferences.roadSurface;
  const legs: Omit<TripDayRouteLeg, 'id' | 'tripDayId'>[] = [];
  let fallback = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    if (samePlace(from.location, to.location)) continue;
    const route = await driveBetween(from.location, to.location, { avoidTolls, roadSurface }, routing);
    if (routing && route.provider === STRAIGHT_LINE) fallback++;
    legs.push({
      order: legs.length + 1,
      ...(from.stopId ? { fromStopId: from.stopId } : {}),
      ...(to.stopId ? { toStopId: to.stopId } : {}),
      fromLocation: from.location, toLocation: to.location,
      distanceMetres: route.distanceMetres, durationSeconds: route.durationSeconds,
      provider: route.provider, calculatedAt: route.calculatedAt,
      ...(route.geometry ? { geometry: route.geometry } : {}),
      ...(route.tollMetres !== undefined ? { tollMetres: route.tollMetres } : {}),
    });
  }
  // The stops may have changed while the routing service was answering: these legs would then be for the old plan.
  if (JSON.stringify(dayPoints(store, tripId, dayId)) !== JSON.stringify(points)) return refreshDayRouteLegs(store, tripId, dayId, routing, avoidTolls);
  return { routeLegs: store.replaceRouteLegs(dayId, legs, { snapshot: false }), fallback };
}
