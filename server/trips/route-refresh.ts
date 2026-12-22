import { isProviderResponse, UnsupportedProviderCapabilityError, type RouteOptions, type RoutingProvider } from '../providers/contracts.ts';
import type { Location, TripDayRouteLeg } from './model.ts';
import type { TripStore } from './store.ts';

export const STRAIGHT_LINE = 'straight-line';
const STRAIGHT_LINE_SPEED = 60 / 3.6; // metres per second: a rough 60 km/h, labelled as an estimate in the UI

/** Great-circle distance in metres. */
export function straightLineMetres(a: Location, b: Location): number {
  const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const same = (a: Location, b: Location) => Math.abs(a.latitude - b.latitude) < 1e-6 && Math.abs(a.longitude - b.longitude) < 1e-6;

/**
 * Works out a day's legs from where it starts, through its stops in order, to where it ends, and saves them.
 * Start: the day's own start, else the trip start on the first day, else where the previous day finished.
 * End: the day's own end, else on the last day the trip's destination, or the trip start for a loop.
 * A day with no stops still has a leg when it has an end to reach, so an empty last day keeps the drive to the destination.
 * Legs the routing service can't answer fall back to straight lines, so totals always show; `fallback` says how many.
 */
export async function refreshDayRouteLegs(store: TripStore, tripId: string, dayId: string, routing?: RoutingProvider, avoidTolls = true): Promise<{ routeLegs: TripDayRouteLeg[]; fallback: number }> {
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

  const points: Array<{ location: Location; stopId?: string }> = [{ location: start }, ...stops.map(s => ({ location: s.location, stopId: s.id })), ...(end ? [{ location: end }] : [])];
  const legs: Omit<TripDayRouteLeg, 'id' | 'tripDayId'>[] = [];
  let fallback = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    if (same(from.location, to.location)) continue;
    let route: { distanceMetres: number; durationSeconds: number; provider: string; calculatedAt: string; geometry?: string; tollMetres?: number } | undefined;
    if (routing) {
      try {
        // A road route that breaks a preference beats a straight line, so drop the rules the server can't promise,
        // the road surface first (OSRM can't follow it), then tolls (only some OSRM profiles can leave them out).
        const tries: RouteOptions[] = [{ avoidTolls, roadSurface: trip.preferences.roadSurface }, { avoidTolls, roadSurface: 'any' }, { avoidTolls: false, roadSurface: 'any' }];
        let response: unknown;
        for (const options of tries.filter((t, i) => !tries.slice(0, i).some(u => u.avoidTolls === t.avoidTolls && u.roadSurface === t.roadSurface))) {
          try { response = await routing.route(from.location, to.location, options); break; }
          catch (error) { if (!(error instanceof UnsupportedProviderCapabilityError)) throw error; }
        }
        const r = isProviderResponse(response) ? response.data : undefined;
        if (r && Number.isFinite(r.distanceMetres) && r.distanceMetres >= 0 && Number.isFinite(r.durationSeconds) && r.durationSeconds >= 0 && r.provider && !Number.isNaN(Date.parse(r.calculatedAt))) route = r;
      } catch { /* falls back to a straight line below */ }
      if (!route) fallback++;
    }
    if (!route) {
      const distanceMetres = Math.round(straightLineMetres(from.location, to.location));
      route = { distanceMetres, durationSeconds: Math.round(distanceMetres / STRAIGHT_LINE_SPEED), provider: STRAIGHT_LINE, calculatedAt: new Date().toISOString() };
    }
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
  return { routeLegs: store.replaceRouteLegs(dayId, legs, { snapshot: false }), fallback };
}
