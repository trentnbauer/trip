import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { validTimestamp } from './journal.ts';
import type { AppUser, TripStore } from './store.ts';
import { parseStopCreate } from './stop-validation.ts';
import { parseStopUpdate } from './stop-update-validation.ts';
import { visitedElsewhere } from './visited.ts';

const MAX_BODY_BYTES = 1024 * 1024;
const STOP_CREATE_KEYS = new Set(['placeId', 'name', 'category', 'location', 'description', 'durationMinutes', 'notes', 'details', 'mustArriveBy', 'bookingReference']);

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(415, tl('Content-Type must be application/json'));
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

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** PATCH /api/trips/{id}/stops: a new order for the stops of several days at once, which can move them between those days. */
async function handleTripOrder(req: IncomingMessage, res: ServerResponse, rawTripId: string, store?: TripStore): Promise<void> {
  if (!store) { sendJson(res, 503, { error: tl('Trip storage is unavailable') }); return; }
  let tripId: string;
  try { tripId = decodeURIComponent(rawTripId); } catch { sendJson(res, 400, { error: tl('Invalid trip ID') }); return; }
  if (!store.get(tripId)) { sendJson(res, 404, { error: tl('Not found') }); return; }
  if (req.method !== 'PATCH') { methodNotAllowed(res, ['PATCH']); return; }
  try {
    const body = await readJsonBody(req);
    if (!isRecord(body) || Object.keys(body).some(key => key !== 'days') || !Array.isArray(body.days)
      || body.days.some(day => !isRecord(day) || Object.keys(day).some(key => key !== 'dayId' && key !== 'orderedStopIds')
        || typeof day.dayId !== 'string' || !Array.isArray(day.orderedStopIds) || day.orderedStopIds.some(id => typeof id !== 'string'))) {
      throw new RequestError(400, tl('Invalid stop order'));
    }
    const days = body.days as Array<{ dayId: string; orderedStopIds: string[] }>;
    try { store.reorderTripStops(tripId, days); }
    catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) throw new RequestError(400, tl('Invalid stop order'));
      throw error;
    }
    sendJson(res, 200, { days: days.map(({ dayId }) => ({ dayId, stops: store.listDayStops(dayId) })) });
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    sendJson(res, error.status, { error: error.message });
  }
}

/** Handles stop and day-stop association routes, independently of the trip and day collection handlers. */
export async function handleTripStopApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  /** The signed-in person, when sign-in is on: only visits on trips they can open are shown. */
  user?: AppUser,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  if (parts.length === 2 && parts[1] === 'stops') { await handleTripOrder(req, res, parts[0], store); return true; }
  if (parts.length !== 4 && parts.length !== 5 && parts.length !== 6) return false;
  if (parts[1] !== 'days' || parts[3] !== 'stops' || (parts.length === 6 && parts[5] !== 'visited')) return false;
  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }

  let tripId: string, dayId: string, stopId: string | undefined;
  try {
    tripId = decodeURIComponent(parts[0]);
    dayId = decodeURIComponent(parts[2]);
    stopId = parts.length >= 5 ? decodeURIComponent(parts[4]) : undefined;
  } catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }

  if (!store.get(tripId) || !store.getDay(tripId, dayId)) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }

  try {
    if (parts.length === 4) {
      if (req.method === 'GET') {
        const earlierVisit = visitedElsewhere(store, tripId, user);
        sendJson(res, 200, { stops: store.listDayStops(dayId).map(entry => {
          const visitedBefore = earlierVisit(entry.stop);
          return { ...entry, ...(visitedBefore ? { visitedBefore } : {}) };
        }) });
        return true;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!isRecord(body)) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: [{ path: '', message: 'Request body must be a plain JSON object.' }] });
          return true;
        }
        const unknownKeys = Object.keys(body).filter(key => !STOP_CREATE_KEYS.has(key));
        if (unknownKeys.length) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: unknownKeys.map(path => ({ path, message: 'This field cannot be supplied when creating a stop.' })) });
          return true;
        }
        const parsed = parseStopCreate(body);
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        const currentStops = store.listDayStops(dayId);
        const order = currentStops.reduce((maximum, item) => Math.max(maximum, item.association.order), 0) + 1;
        const stop = store.createStop({ ...parsed.value, origin: 'manual' });
        try {
          const association = store.addStopToDay(dayId, stop.id, order);
          const visitedBefore = visitedElsewhere(store, tripId, user)(stop);
          sendJson(res, 201, { association, stop, ...(visitedBefore ? { visitedBefore } : {}) }, {
            location: `/api/trips/${encodeURIComponent(tripId)}/days/${encodeURIComponent(dayId)}/stops/${encodeURIComponent(stop.id)}`,
          });
        } catch (error) {
          store.deleteStop(stop.id);
          throw error;
        }
        return true;
      }
      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (!isRecord(body) || Object.keys(body).some(key => key !== 'orderedStopIds')
          || !Array.isArray(body.orderedStopIds) || body.orderedStopIds.some(id => typeof id !== 'string')) {
          sendJson(res, 400, { error: tl('Invalid stop order') });
          return true;
        }
        try {
          store.reorderDayStops(dayId, body.orderedStopIds as string[]);
        } catch (error) {
          if (error instanceof TypeError || error instanceof RangeError) {
            sendJson(res, 400, { error: tl('Invalid stop order') });
            return true;
          }
          throw error;
        }
        sendJson(res, 200, { stops: store.listDayStops(dayId) });
        return true;
      }
      methodNotAllowed(res, ['GET', 'POST', 'PATCH']);
      return true;
    }

    const entry = store.listDayStops(dayId).find(item => item.stop.id === stopId);
    if (parts.length === 6) {
      if (req.method !== 'PATCH') {
        methodNotAllowed(res, ['PATCH']);
        return true;
      }
      if (!entry) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const body = await readJsonBody(req);
      if (isRecord(body) && body.visitedAt !== undefined && (typeof body.visitedAt !== 'string' || !validTimestamp(body.visitedAt))) {
        sendJson(res, 400, { error: tl('Validation failed'), issues: [{ path: 'visitedAt', message: 'Expected an ISO 8601 time with a time zone.' }] });
        return true;
      }
      if (!isRecord(body) || Object.keys(body).some(key => key !== 'visited' && key !== 'visitedAt') || typeof body.visited !== 'boolean') {
        sendJson(res, 400, { error: tl('Validation failed'), issues: [{ path: 'visited', message: 'Expected a boolean value.' }] });
        return true;
      }
      const association = store.setStopVisited(dayId, stopId!, body.visited, body.visitedAt as string | undefined);
      if (!association) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, { association });
      return true;
    }
    if (req.method === 'GET') {
      if (!entry) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, entry);
      return true;
    }
    if (req.method === 'PATCH') {
      if (!entry) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const body = await readJsonBody(req);
      // Read again: another change may have been saved while this one was arriving.
      const current = store.listDayStops(dayId).find(item => item.stop.id === stopId);
      if (!current) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      // dayId moves the stop to the end of another day; everything else in the body is the stop itself.
      const { dayId: toDayId = dayId, ...changes } = isRecord(body) ? body : {};
      if (toDayId !== dayId) {
        if (typeof toDayId !== 'string' || !store.getDay(tripId, toDayId)) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: [{ path: 'dayId', message: 'Choose a day of this trip.' }] });
          return true;
        }
        if (store.listDayStops(toDayId).some(item => item.stop.id === stopId)) {
          sendJson(res, 409, { error: tl('This stop is already on that day') });
          return true;
        }
      }
      const parsed = parseStopUpdate(isRecord(body) ? changes : body, current.stop);
      if (!parsed.ok) {
        sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
        return true;
      }
      // A stop someone edits is theirs now: redoing its day with AI ideas keeps it.
      if (!store.updateStop({ ...current.stop, ...parsed.value, origin: 'manual' })) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      if (toDayId !== dayId) store.moveStopToDay(dayId, stopId!, toDayId as string);
      const updated = store.listDayStops(toDayId as string).find(item => item.stop.id === stopId);
      const visitedBefore = updated && visitedElsewhere(store, tripId, user)(updated.stop);
      sendJson(res, 200, { ...updated, ...(visitedBefore ? { visitedBefore } : {}) });
      return true;
    }
    if (req.method === 'DELETE') {
      if (!store.removeStopFromDay(dayId, stopId!)) sendJson(res, 404, { error: tl('Not found') });
      else res.writeHead(204, { 'cache-control': 'no-store' }).end();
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
