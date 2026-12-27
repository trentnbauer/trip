import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';
import type { TripPhotoStore } from './photo-store.ts';
import { parseRevisionCreate } from './revision-validation.ts';
import { tripTimeZone } from './trip-zone.ts';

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

function methodNotAllowed(res: ServerResponse, allowed: string[]): void {
  sendJson(res, 405, { error: tl('Method not allowed') }, { allow: allowed.join(', ') });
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

/** Handles explicit trip revision snapshot creation, retrieval and restoring, and the list of removed stops. */
export async function handleTripRevisionApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  photos?: TripPhotoStore,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  const removed = parts[1] === 'removed-stops' && parts.length <= 3;
  const restoring = parts.length === 4 && parts[3] === 'restore';
  if (!removed && ((parts.length !== 2 && parts.length !== 3 && !restoring) || parts[1] !== 'revisions')) return false;

  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }

  let tripId: string, revisionId: string | undefined;
  try {
    tripId = decodeURIComponent(parts[0]);
    revisionId = parts.length >= 3 ? decodeURIComponent(parts[2]) : undefined;
  } catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }

  const existing = store.get(tripId);
  if (!existing) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }

  if (removed) {
    if (!revisionId) {
      if (req.method !== 'GET') methodNotAllowed(res, ['GET']);
      else sendJson(res, 200, { removedStops: store.listRemovedStops(tripId) });
    } else if (req.method !== 'POST') methodNotAllowed(res, ['POST']);
    else if (!store.listDays(tripId).length) sendJson(res, 409, { error: tl('Add a day to this trip first.') });
    else {
      const entry = store.putBackStop(tripId, revisionId);
      if (entry) sendJson(res, 201, entry);
      else sendJson(res, 404, { error: tl('Not found') });
    }
    return true;
  }

  try {
    if ((revisionId === 'undo' || revisionId === 'redo') && !restoring) {
      if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return true; }
      const body = await readJsonBody(req);
      const within = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(key => key === 'withinSeconds') ? (body as { withinSeconds?: unknown }).withinSeconds : null;
      if (within !== undefined && !(typeof within === 'number' && within >= 0)) {
        sendJson(res, 400, { error: tl('Validation failed'), issues: [{ path: 'withinSeconds', message: 'Expected a number of seconds.' }] });
        return true;
      }
      const trip = store.stepChange(tripId, revisionId, within);
      if (!trip) { sendJson(res, 409, { error: revisionId === 'undo' ? tl('Nothing to undo.') : tl('Nothing to redo.') }); return true; }
      if (tripTimeZone(trip) !== tripTimeZone(existing)) photos?.forgetZonedPlacements(tripId);
      sendJson(res, 200, { trip });
      return true;
    }
    if (!revisionId) {
      if (req.method === 'GET') {
        sendJson(res, 200, { revisions: store.listRevisions(tripId) });
        return true;
      }
      if (req.method === 'POST') {
        const parsed = parseRevisionCreate(await readJsonBody(req));
        if (!parsed.ok) {
          sendJson(res, 400, { error: tl('Validation failed'), issues: parsed.issues });
          return true;
        }
        const revision = store.createRevision(tripId, parsed.value.reason);
        sendJson(res, 201, { revision }, {
          location: `/api/trips/${encodeURIComponent(tripId)}/revisions/${encodeURIComponent(revision.id)}`,
        });
        return true;
      }
      methodNotAllowed(res, ['GET', 'POST']);
      return true;
    }

    if (restoring) {
      if (req.method !== 'POST') methodNotAllowed(res, ['POST']);
      else if (!store.getRevision(tripId, revisionId)) sendJson(res, 404, { error: tl('Not found') });
      else {
        const trip = store.restoreRevision(tripId, revisionId);
        if (tripTimeZone(trip) !== tripTimeZone(existing)) photos?.forgetZonedPlacements(tripId);
        sendJson(res, 200, { trip });
      }
      return true;
    }

    if (req.method !== 'GET') {
      methodNotAllowed(res, ['GET']);
      return true;
    }
    const revision = store.getRevision(tripId, revisionId);
    if (!revision) sendJson(res, 404, { error: tl('Not found') });
    else sendJson(res, 200, { revision });
    return true;
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(res, error.status, { error: error.message });
      return true;
    }
    throw error;
  }
}
