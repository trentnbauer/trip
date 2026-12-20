import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

/** Returns an aggregate view of visited stops and stored route estimates for a trip. */
export async function handleTripProgressApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  if (parts.length !== 2 || parts[1] !== 'progress') return false;
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'GET' });
    return true;
  }
  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }
  let tripId: string;
  try { tripId = decodeURIComponent(parts[0]); }
  catch { sendJson(res, 400, { error: tl('Validation failed') }); return true; }
  if (!store.get(tripId)) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }

  const days = store.listDays(tripId);
  let totalStops = 0;
  let visitedStops = 0;
  let distanceMetres = 0;
  let drivingSeconds = 0;
  const dayProgress = days.map(day => {
    const stops = store.listDayStops(day.id);
    const visited = stops.filter(({ association }) => Boolean(association.visitedAt)).length;
    const routeLegs = store.listRouteLegs(day.id);
    const dayDistanceMetres = routeLegs.reduce((sum, leg) => sum + leg.distanceMetres, 0);
    const dayDrivingSeconds = routeLegs.reduce((sum, leg) => sum + leg.durationSeconds, 0);
    totalStops += stops.length;
    visitedStops += visited;
    distanceMetres += dayDistanceMetres;
    drivingSeconds += dayDrivingSeconds;
    return {
      dayId: day.id,
      dayNumber: day.dayNumber,
      ...(day.date ? { date: day.date } : {}),
      totalStops: stops.length,
      visitedStops: visited,
      remainingStops: stops.length - visited,
      completionPercent: stops.length ? Math.round(visited / stops.length * 100) : 0,
      complete: stops.length > 0 && visited === stops.length,
      distanceMetres: dayDistanceMetres,
      drivingSeconds: dayDrivingSeconds,
    };
  });
  sendJson(res, 200, {
    tripId,
    totalStops,
    visitedStops,
    remainingStops: totalStops - visitedStops,
    completionPercent: totalStops ? Math.round(visitedStops / totalStops * 100) : 0,
    distanceMetres,
    drivingSeconds,
    days: dayProgress,
  });
  return true;
}
