import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';
import { parseRouteLegsReplace } from './route-leg-validation.ts';
import { refreshDayRouteLegs } from './route-refresh.ts';
import type { RoutingProvider } from '../providers/contracts.ts';

const MAX_BODY_BYTES = 1024 * 1024;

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

function methodNotAllowed(res: ServerResponse): void {
  sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'GET, PUT' });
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

/** Handles retrieval and full replacement of a trip day's route estimates. */
export async function handleTripRouteLegApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  providers?: { routing?: RoutingProvider },
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  const refresh = parts.length === 5 && parts[4] === 'refresh';
  if ((parts.length !== 4 && !refresh) || parts[1] !== 'days' || parts[3] !== 'route-legs') return false;

  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }

  let tripId: string, dayId: string;
  try {
    tripId = decodeURIComponent(parts[0]);
    dayId = decodeURIComponent(parts[2]);
  } catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }

  if (!store.get(tripId) || !store.getDay(tripId, dayId)) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }

  try {
    if (refresh) {
      // Recalculates the day's legs from its stops: the routing service when set up, straight lines otherwise.
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'POST' });
        return true;
      }
      try {
        sendJson(res, 200, await refreshDayRouteLegs(store, tripId, dayId, providers?.routing, new URL(req.url ?? '/', 'http://localhost').searchParams.get('tolls') !== 'allow'));
      } catch (error) {
        // The day was removed while its route was being worked out.
        if (store.getDay(tripId, dayId)) throw error;
        sendJson(res, 404, { error: tl('Not found') });
      }
      return true;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { routeLegs: store.listRouteLegs(dayId) });
      return true;
    }
    if (req.method !== 'PUT') {
      methodNotAllowed(res);
      return true;
    }
    const parsed = parseRouteLegsReplace(await readJsonBody(req));
    if (!parsed.ok) {
      sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
      return true;
    }
    try {
      const routeLegs = store.replaceRouteLegs(dayId, parsed.value.legs);
      sendJson(res, 200, { routeLegs });
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        sendJson(res, 400, { error: tl('Invalid route legs') });
        return true;
      }
      throw error;
    }
    return true;
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(res, error.status, { error: error.message });
      return true;
    }
    throw error;
  }
}
