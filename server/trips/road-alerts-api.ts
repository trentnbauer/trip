import type { IncomingMessage, ServerResponse } from 'node:http';
import tzLookup from '@photostructure/tz-lookup';
import { tl } from '../../lib/i18n.ts';
import { decodePolyline } from '../exports/gpx.ts';
import type { AlertShape, FeedCheck, VictoriaAlert, VictoriaAlerts } from '../providers/victoria-alerts.ts';
import type { TripCompletionStore } from './completion-store.ts';
import type { Coordinates, Trip, TripDay } from './model.ts';
import type { TripStore } from './store.ts';
import { tripTimeZone } from './trip-zone.ts';

type Point = [number, number]; // longitude, latitude
export interface DayAlerts {
  dayId: string;
  /** How much of the day the feeds cover. */
  inVictoria: 'all' | 'part' | 'none';
  /** Some drives are only straight-line guesses, so the roads they take aren't known. */
  unmapped: boolean;
  alerts: Array<Omit<VictoriaAlert, 'shapes' | 'within' | 'statewide'> & { /** Metres from the route; 0 when it goes through. */ metres?: number }>;
}
const ORDER: VictoriaAlert['kind'][] = ['emergency', 'closed', 'watch', 'fire', 'flood', 'advice', 'info'];

/** Metres between two lines (or points) near each other, on a flat map around the first. */
function segmentMetres(a: Point, b: Point, c: Point, d: Point): number {
  const k = Math.cos(a[1] * Math.PI / 180) * 111_320, flat = (p: Point): Point => [(p[0] - a[0]) * k, (p[1] - a[1]) * 110_540];
  const [A, B, C, D] = [flat(a), flat(b), flat(c), flat(d)];
  const cross = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (cross(A, B, C) * cross(A, B, D) < 0 && cross(C, D, A) * cross(C, D, B) < 0) return 0;
  const toSegment = (p: Point, q: Point, r: Point) => {
    const dx = r[0] - q[0], dy = r[1] - q[1], t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(q[0] + t * dx - p[0], q[1] + t * dy - p[1]);
  };
  return Math.min(toSegment(A, C, D), toSegment(B, C, D), toSegment(C, A, B), toSegment(D, A, B));
}
/** Even-odd over the outline and its holes. */
const inside = (p: Point, rings: Point[][]): boolean => rings.reduce((hit, ring) => ring.reduce((h, b, i) => {
  const a = ring[(i || ring.length) - 1];
  return (a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] ? !h : h;
}, hit), false);

/** How far a path is from a shape, in metres, or undefined when it is further than `within`. A path of one point is a place. */
export function shapeMetres(path: Point[], shape: AlertShape, within: number): number | undefined {
  const all = shape.rings.flat(), of = (i: 0 | 1) => all.reduce(([lo, hi], p) => [Math.min(lo, p[i]), Math.max(hi, p[i])], [Infinity, -Infinity]);
  const [south, north] = of(1), [west, east] = of(0), dLat = within / 110_000, dLng = dLat / Math.cos(Math.min(80, Math.max(Math.abs(south), Math.abs(north))) * Math.PI / 180);
  let best = Infinity;
  for (let i = path.length > 1 ? 1 : 0; i < path.length; i++) {
    const a = path[Math.max(0, i - 1)], b = path[i];
    if (Math.max(a[0], b[0]) < west - dLng || Math.min(a[0], b[0]) > east + dLng || Math.max(a[1], b[1]) < south - dLat || Math.min(a[1], b[1]) > north + dLat) continue;
    if (shape.type === 'area' && (inside(a, shape.rings) || inside(b, shape.rings))) return 0;
    for (const ring of shape.rings) for (let j = ring.length > 1 ? 1 : 0; j < ring.length; j++) best = Math.min(best, segmentMetres(a, b, ring[Math.max(0, j - 1)], ring[j]));
    if (best === 0) return 0;
  }
  return best <= within ? best : undefined;
}

/** The days about to be driven: today's and tomorrow's, and once under way any before them, or with no date, that still have stops to visit. */
export function daysAhead(trip: Trip, days: TripDay[], underway: boolean, stopsLeft: (day: TripDay) => boolean, now = new Date()): TripDay[] {
  if (trip.status === 'completed') return [];
  const date = (at: Date) => at.toLocaleDateString('en-CA', { timeZone: tripTimeZone(trip) });
  const today = date(now), tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  return days.filter(day => day.date === today || day.date === tomorrow || (underway && (!day.date || day.date < today) && stopsLeft(day)));
}

/**
 * How much of the paths is in Victoria, going by time zone: the state has its own. Near the border that can be wrong by a few
 * kilometres (Swan Hill counts as New South Wales), so 'none' is only for places about 30 km or more away from it. Undefined outside Australia.
 */
function coverage(paths: Point[][]): DayAlerts['inVictoria'] | undefined {
  const zones = new Set<string>(), zoneAt = (lat: number, lng: number) => { try { return tzLookup(lat, lng); } catch { return ''; /* not a place on Earth */ } };
  for (const path of paths) for (const [i, [lng, lat]] of path.entries()) {
    if (i % Math.ceil(path.length / 200) && i !== path.length - 1) continue;
    const zone = zoneAt(lat, lng);
    if (zone.startsWith('Australia/')) zones.add(zone === 'Australia/Melbourne' ? 'in' : [[.3, 0], [-.3, 0], [0, .3], [0, -.3], [.2, .2], [.2, -.2], [-.2, .2], [-.2, -.2]].some(([y, x]) => zoneAt(lat + y, lng + x) === 'Australia/Melbourne') ? 'near' : 'out');
  }
  if (!zones.size) return undefined;
  return zones.has('in') ? (zones.size > 1 ? 'part' : 'all') : zones.has('near') ? 'part' : 'none';
}

const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));
};

/** GET /api/trips/:id/road-alerts: fires, floods and closed roads now on or near the days about to be driven, and how well that could be checked. */
export async function handleTripRoadAlertsApi(req: IncomingMessage, res: ServerResponse, store?: TripStore, alerts?: VictoriaAlerts, completions?: TripCompletionStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/road-alerts\/?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (req.method !== 'GET') { send(res, 405, { error: tl('Method not allowed') }, { allow: 'GET' }); return true; }
  if (!store) { send(res, 503, { error: tl('Trip storage is unavailable') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { send(res, 400, { error: tl('Invalid trip ID') }); return true; }
  const trip = store.get(tripId);
  if (!trip) { send(res, 404, { error: tl('Not found') }); return true; }
  if (!alerts) { send(res, 503, { error: tl('Fire and road closure warnings are turned off on this server.'), notConfigured: true }); return true; }

  const point = (at: Coordinates): Point => [at.longitude, at.latitude];
  const underway = !!completions?.started()[tripId];
  const days = daysAhead(trip, store.listDays(tripId), underway, day => store.listDayStops(day.id).some(({ association }) => !association.visitedAt)).flatMap(day => {
    let unmapped = false;
    const paths: Point[][] = store.listDayStops(day.id).map(({ stop }) => [point(stop.location)]);
    for (const leg of store.listRouteLegs(day.id)) {
      let road: Point[] = [];
      try { road = leg.geometry ? decodePolyline(leg.geometry).map(point) : []; } catch { /* as unknown as a missing one */ }
      if (road.length > 1) paths.push(road);
      else if (leg.distanceMetres > 0) { unmapped = true; paths.push([point(leg.fromLocation)], [point(leg.toLocation)]); }
    }
    const inVictoria = coverage(paths);
    return inVictoria ? [{ day, paths, unmapped, inVictoria }] : [];
  });
  const checks = days.some(d => d.inVictoria !== 'none') ? await alerts.check() : undefined;
  const found = [checks?.emergency, checks?.roads].flatMap(check => check?.alerts ?? []);
  const state = (check?: FeedCheck) => check && { ok: check.ok, checkedAt: check.checkedAt };
  send(res, 200, {
    days: days.map(({ day, paths, unmapped, inVictoria }): DayAlerts => ({
      dayId: day.id, inVictoria, unmapped,
      alerts: inVictoria === 'none' ? [] : found.flatMap(({ shapes, within, statewide, ...alert }) => {
        const near = paths.flatMap(path => shapes.map(shape => shapeMetres(path, shape, within))).filter(m => m !== undefined);
        return near.length ? [{ ...alert, metres: Math.round(Math.min(...near)) }] : statewide ? [alert] : [];
      }).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.metres ?? 0) - (b.metres ?? 0)),
    })),
    ...(checks ? { emergency: state(checks.emergency), ...(checks.roads ? { roads: state(checks.roads) } : {}) } : {}),
  });
  return true;
}
