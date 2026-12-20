import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';

const MAX_BODY_BYTES = 64 * 1024;
class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(415, tl('Content-Type must be application/json'));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, tl('Request body is too large'));
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new RequestError(400, tl('Invalid JSON request body')); }
}
function methodNotAllowed(res: ServerResponse, allow: string): void {
  sendJson(res, 405, { error: tl('Method not allowed') }, { allow });
}

/** Handles trip packing/checklist item CRUD and ordering. Checklist state is separate from itinerary revisions. */
export async function handleTripChecklistApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  if (parts.length < 2 || parts[1] !== 'checklist' || parts.length > 3) return false;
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

  try {
    if (parts.length === 2) {
      if (req.method === 'GET') {
        sendJson(res, 200, { items: store.listChecklistItems(tripId) });
        return true;
      }
      if (req.method !== 'POST') {
        methodNotAllowed(res, 'GET, POST');
        return true;
      }
      const body = await readJsonBody(req);
      if (!isRecord(body) || Object.keys(body).some(key => key !== 'text')
        || typeof body.text !== 'string' || !body.text.trim() || body.text.trim().length > 240) {
        throw new RequestError(400, tl('Validation failed'));
      }
      const item = store.createChecklistItem(tripId, body.text);
      sendJson(res, 201, { item }, { location: `/api/trips/${encodeURIComponent(tripId)}/checklist/${encodeURIComponent(item.id)}` });
      return true;
    }

    const itemId = parts[2];
    if (itemId === 'reorder') {
      if (req.method !== 'PUT') {
        methodNotAllowed(res, 'PUT');
        return true;
      }
      const body = await readJsonBody(req);
      if (!isRecord(body) || Object.keys(body).some(key => key !== 'itemIds')
        || !Array.isArray(body.itemIds) || body.itemIds.length > 200
        || body.itemIds.some(id => typeof id !== 'string' || !id.trim())) {
        throw new RequestError(400, tl('Validation failed'));
      }
      try {
        sendJson(res, 200, { items: store.reorderChecklistItems(tripId, body.itemIds as string[]) });
      } catch (error) {
        if (error instanceof RangeError) throw new RequestError(400, tl('Validation failed'));
        throw error;
      }
      return true;
    }

    if (req.method === 'GET') {
      const item = store.listChecklistItems(tripId).find(value => value.id === itemId);
      if (!item) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, { item });
      return true;
    }
    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      if (!isRecord(body) || Object.keys(body).length === 0
        || Object.keys(body).some(key => key !== 'text' && key !== 'completed')
        || (body.text !== undefined && (typeof body.text !== 'string' || !body.text.trim() || body.text.trim().length > 240))
        || (body.completed !== undefined && typeof body.completed !== 'boolean')) {
        throw new RequestError(400, tl('Validation failed'));
      }
      const item = store.updateChecklistItem(tripId, itemId, {
        ...(typeof body.text === 'string' ? { text: body.text } : {}),
        ...(typeof body.completed === 'boolean' ? { completed: body.completed } : {}),
      });
      if (!item) sendJson(res, 404, { error: tl('Not found') });
      else sendJson(res, 200, { item });
      return true;
    }
    if (req.method === 'DELETE') {
      if (!store.deleteChecklistItem(tripId, itemId)) sendJson(res, 404, { error: tl('Not found') });
      else res.writeHead(204, { 'cache-control': 'no-store' }).end();
      return true;
    }
    methodNotAllowed(res, 'GET, PATCH, DELETE');
    return true;
  } catch (error) {
    if (error instanceof RequestError) sendJson(res, error.status, { error: error.message });
    else if (error instanceof TypeError || error instanceof RangeError) sendJson(res, 400, { error: tl('Validation failed') });
    else throw error;
    return true;
  }
}
