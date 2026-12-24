import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { Trip } from './model.ts';
import type { AppUser, TripStore } from './store.ts';
import { accessTo } from './sharing.ts';
import { parseTripCreate } from './validation.ts';
import { parseTripUpdate } from './update-validation.ts';
import { parseTripDayCreate } from './day-validation.ts';
import { parseTripDayUpdate } from './day-update-validation.ts';
import { buildDaySchedule } from './schedule.ts';
import { dayPoints, samePlace } from './route-refresh.ts';
import type { TripPhotoStore } from './photo-store.ts';
import { automaticTimeZone, tripTimeZone } from './trip-zone.ts';

const MAX_BODY_BYTES = 1024 * 1024;

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new RequestError(415, tl('Content-Type must be application/json'));
  }

  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      continue;
    }
    if (!tooLarge) chunks.push(buffer);
  }
  if (tooLarge) throw new RequestError(413, tl('Request body is too large'));
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestError(400, tl('Invalid JSON request body'));
  }
}

function methodNotAllowed(res: ServerResponse, allowed: string[]): void {
  sendJson(res, 405, { error: tl('Method not allowed') }, { allow: allowed.join(', ') });
}

/** Handles /api/trips routes. Returns false when the request is not part of this API. */
export async function handleTripApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  /** The signed-in person, when sign-in is on: they see only trips they can open, and own the trips they make. */
  user?: AppUser,
  garageCars: () => Record<string, { id: string; label: string }> = () => ({}),
  /** When each trip that is under way was started, by trip ID. */
  started: () => Record<string, string> = () => ({}),
  photos?: TripPhotoStore,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (pathname !== '/api/trips' && !pathname.startsWith('/api/trips/')) return false;
  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }

  try {
    if (pathname === '/api/trips') {
      if (req.method === 'GET') {
        const zones = (trips: Trip[]) => Object.fromEntries(trips.map(trip => [trip.id, automaticTimeZone(trip)]));
        if (!user) { const trips = store.list(); sendJson(res, 200, { trips, timeZones: zones(trips), summaries: store.listTripSummaries(), garageCars: garageCars(), started: started() }); return true; }
        const sharing = store.listTripSharing(), access: Record<string, string> = {};
        const trips = store.list().filter(trip => { const a = sharing.has(trip.id) ? accessTo(sharing.get(trip.id)!, user) : undefined; if (a) access[trip.id] = a; return !!a; });
        const own = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => access[id]));
        sendJson(res, 200, { trips, timeZones: zones(trips), summaries: own(store.listTripSummaries()), access, garageCars: own(garageCars()), started: own(started()),
          unowned: trips.filter(trip => sharing.get(trip.id)!.ownerId === null).map(trip => trip.id) });
        return true;
      }
      if (req.method === 'POST') {
        const parsed = parseTripCreate(await readJsonBody(req));
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        const trip = store.create(parsed.value);
        if (user) store.setTripOwner(trip.id, user.id);
        sendJson(res, 201, { trip }, { location: `/api/trips/${encodeURIComponent(trip.id)}` });
        return true;
      }
      methodNotAllowed(res, ['GET', 'POST']);
      return true;
    }

    const parts = pathname.slice('/api/trips/'.length).split('/');
    if (!parts[0]) {
      sendJson(res, 404, { error: tl('Not found') });
      return true;
    }
    let tripId: string;
    try {
      tripId = decodeURIComponent(parts[0]);
    } catch {
      sendJson(res, 400, { error: tl('Invalid trip ID') });
      return true;
    }

    if (parts.length === 2 && parts[1] === 'duplicate') {
      if (req.method !== 'POST') {
        methodNotAllowed(res, ['POST']);
        return true;
      }
      if (!store.get(tripId)) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      try {
        const trip = store.duplicateTrip(tripId);
        if (!trip) {
          sendJson(res, 404, { error: tl('Not found') });
          return true;
        }
        if (user) store.setTripOwner(trip.id, user.id);
        sendJson(res, 201, { trip }, { location: `/api/trips/${encodeURIComponent(trip.id)}` });
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) {
          sendJson(res, 422, { error: tl('The trip could not be duplicated safely.') });
          return true;
        }
        throw error;
      }
      return true;
    }

    if (parts.length === 2 && parts[1] === 'days') {
      if (!store.get(tripId)) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      if (req.method === 'GET') {
        sendJson(res, 200, { days: store.listDays(tripId) });
        return true;
      }
      if (req.method === 'POST') {
        const parsed = parseTripDayCreate(await readJsonBody(req));
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        if (store.listDays(tripId).some(day => day.dayNumber === parsed.value.dayNumber)) {
          sendJson(res, 409, { error: tl('A trip day with this day number already exists') });
          return true;
        }
        const day = store.createDay(tripId, parsed.value);
        sendJson(res, 201, { day }, { location: `/api/trips/${encodeURIComponent(tripId)}/days/${encodeURIComponent(day.id)}` });
        return true;
      }
      methodNotAllowed(res, ['GET', 'POST']);
      return true;
    }

    if (parts.length === 4 && parts[1] === 'days' && parts[3] === 'schedule') {
      if (req.method !== 'GET') {
        methodNotAllowed(res, ['GET']);
        return true;
      }
      let dayId: string;
      try {
        dayId = decodeURIComponent(parts[2]);
      } catch {
        sendJson(res, 400, { error: tl('Invalid trip ID') });
        return true;
      }
      const trip = store.get(tripId);
      const day = store.getDay(tripId, dayId);
      if (!trip || !day) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const startTime = new URL(req.url ?? '/', 'http://localhost').searchParams.get('startTime');
      if (!startTime || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
        sendJson(res, 400, { error: tl('Validation failed') });
        return true;
      }
      const dayStops = store.listDayStops(dayId).map(({ association, stop }) => ({
        association: { order: association.order },
        stop: { id: stop.id, name: stop.name, category: stop.category, durationMinutes: stop.durationMinutes },
      }));
      const routeLegs = store.listRouteLegs(dayId);
      const drivingLegs = [
        ...routeLegs.flatMap(leg => leg.toStopId ? [{ toStopId: leg.toStopId, durationSeconds: leg.durationSeconds }] : []),
        // Two points at the same place have no drive between them, so no leg is saved.
        ...dayPoints(store, tripId, dayId).flatMap((point, i, points) => point.stopId && samePlace(points[i - 1].location, point.location)
          && !routeLegs.some(leg => leg.toStopId === point.stopId) ? [{ toStopId: point.stopId, durationSeconds: 0 }] : []),
      ];
      const finalDrivingSeconds = routeLegs
        .filter(leg => !leg.toStopId)
        .reduce((total, leg) => total + leg.durationSeconds, 0);
      try {
        const schedule = buildDaySchedule(startTime, dayStops, drivingLegs, trip.preferences, finalDrivingSeconds);
        sendJson(res, 200, { schedule, routeLegs });
      } catch {
        sendJson(res, 422, { error: tl('Validation failed') });
      }
      return true;
    }

    if (parts.length === 3 && parts[1] === 'days') {
      let dayId: string;
      try {
        dayId = decodeURIComponent(parts[2]);
      } catch {
        sendJson(res, 400, { error: tl('Invalid trip ID') });
        return true;
      }
      if (!store.get(tripId)) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const existingDay = store.getDay(tripId, dayId);
      if (req.method === 'GET') {
        if (!existingDay) sendJson(res, 404, { error: tl('Not found') });
        else sendJson(res, 200, { day: existingDay });
        return true;
      }
      if (req.method === 'PATCH') {
        if (!existingDay) {
          sendJson(res, 404, { error: tl('Not found') });
          return true;
        }
        const body = await readJsonBody(req);
        // Read again: another change may have been saved while this one was arriving.
        const current = store.getDay(tripId, dayId);
        if (!current) {
          sendJson(res, 404, { error: tl('Not found') });
          return true;
        }
        const parsed = parseTripDayUpdate(body, current);
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        if (store.listDays(tripId).some(day => day.id !== dayId && day.dayNumber === parsed.value.dayNumber)) {
          sendJson(res, 409, { error: tl('A trip day with this day number already exists') });
          return true;
        }
        if (!store.updateDay({ ...current, ...parsed.value })) {
          sendJson(res, 404, { error: tl('Not found') });
          return true;
        }
        sendJson(res, 200, { day: store.getDay(tripId, dayId) });
        return true;
      }
      if (req.method === 'DELETE') {
        if (!store.deleteDay(tripId, dayId)) sendJson(res, 404, { error: tl('Not found') });
        else res.writeHead(204, { 'cache-control': 'no-store' }).end();
        return true;
      }
      methodNotAllowed(res, ['GET', 'PATCH', 'DELETE']);
      return true;
    }

    if (parts.length !== 1) {
      sendJson(res, 404, { error: tl('Not found') });
      return true;
    }
    const id = tripId;

    if (req.method === 'GET') {
      const trip = store.get(id);
      if (!trip) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, { trip });
      return true;
    }
    if (req.method === 'PATCH') {
      if (!store.get(id)) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const body = await readJsonBody(req);
      // Read after the body: another change may have been saved while this one was arriving.
      const existing = store.get(id);
      if (!existing) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const parsed = parseTripUpdate(body, existing);
      if (!parsed.ok) {
        sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
        return true;
      }
      if (!store.update({ ...existing, ...parsed.value })) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const updated = store.get(id)!;
      if (tripTimeZone(updated) !== tripTimeZone(existing)) photos?.forgetZonedPlacements(id);
      sendJson(res, 200, { trip: updated });
      return true;
    }
    if (req.method === 'DELETE') {
      if (!store.delete(id)) sendJson(res, 404, { error: tl('Not found') });
      else {
        res.writeHead(204, { 'cache-control': 'no-store' }).end();
      }
      return true;
    }
    methodNotAllowed(res, ['GET', 'PATCH', 'DELETE']);
    return true;
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(res, error.status, { error: error.message });
      return true;
    }
    throw error;
  }
}
