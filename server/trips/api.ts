import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import { parseTripUpdate } from './update-validation.ts';
import { parseTripDayCreate } from './day-validation.ts';
import { parseTripDayUpdate } from './day-update-validation.ts';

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
        sendJson(res, 200, { trips: store.list() });
        return true;
      }
      if (req.method === 'POST') {
        const parsed = parseTripCreate(await readJsonBody(req));
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        const trip = store.create(parsed.value);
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
        const parsed = parseTripDayUpdate(await readJsonBody(req), existingDay);
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        if (store.listDays(tripId).some(day => day.id !== dayId && day.dayNumber === parsed.value.dayNumber)) {
          sendJson(res, 409, { error: tl('A trip day with this day number already exists') });
          return true;
        }
        if (!store.updateDay({ ...existingDay, ...parsed.value })) {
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
    try {
      id = decodeURIComponent(parts[0]);
    } catch {
      sendJson(res, 400, { error: tl('Invalid trip ID') });
      return true;
    }

    if (req.method === 'GET') {
      const trip = store.get(id);
      if (!trip) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, { trip });
      return true;
    }
    if (req.method === 'PATCH') {
      const existing = store.get(id);
      if (!existing) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      const parsed = parseTripUpdate(await readJsonBody(req), existing);
      if (!parsed.ok) {
        sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
        return true;
      }
      if (!store.update({ ...existing, ...parsed.value })) {
        sendJson(res, 404, { error: tl('Not found') });
        return true;
      }
      sendJson(res, 200, { trip: store.get(id) });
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
