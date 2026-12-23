import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { SavedIdea, TripStore } from './store.ts';
import { parseStopCreate } from './stop-validation.ts';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_CHANGES = 100;

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const isPlaceId = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 500;
const wholeNumber = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

/** An idea is a stop not added yet, so it is checked like one. Undefined when it isn't usable; unknown keys are dropped. */
function parseIdea(input: unknown): SavedIdea | undefined {
  if (!isRecord(input) || !isPlaceId(input.id) || !wholeNumber(input.dayNumber, 1, 366)) return undefined;
  if (input.approximate !== undefined && input.approximate !== true) return undefined;
  if (input.eateries !== undefined && !wholeNumber(input.eateries, 0, 100_000)) return undefined;
  const { name, category, durationMinutes, location, description, details } = input;
  const stop = parseStopCreate({ name, category, durationMinutes, location, ...(description === undefined ? {} : { description }), details });
  if (!stop.ok || !stop.value.details) return undefined;
  return { ...stop.value, details: stop.value.details, id: input.id, dayNumber: input.dayNumber, ...(input.approximate ? { approximate: true } : {}), ...(input.eateries !== undefined ? { eateries: input.eateries as number } : {}) };
}

/** GET and PATCH /api/trips/{id}/ideas: AI ideas nobody has added or dismissed yet. Not part of the itinerary, its revisions or its read-only link. */
export async function handleTripIdeasApi(req: IncomingMessage, res: ServerResponse, store?: TripStore): Promise<boolean> {
  const parts = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '').slice('/api/trips/'.length).split('/');
  if (!req.url?.startsWith('/api/trips/') || parts.length !== 2 || parts[1] !== 'ideas') return false;
  if (!store) { sendJson(res, 503, { error: tl('Trip storage is unavailable') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(parts[0]); }
  catch { sendJson(res, 400, { error: tl('Validation failed') }); return true; }
  if (!store.get(tripId)) { sendJson(res, 404, { error: tl('Not found') }); return true; }
  if (req.method === 'GET') { sendJson(res, 200, { ideas: store.listIdeas(tripId) }); return true; }
  if (req.method !== 'PATCH') { sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'GET, PATCH' }); return true; }

  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') { sendJson(res, 415, { error: tl('Content-Type must be application/json') }); return true; }
  const chunks: Buffer[] = [];
  let size = 0, body: unknown;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { sendJson(res, 413, { error: tl('Request body is too large') }); return true; }
    chunks.push(Buffer.from(chunk));
  }
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { sendJson(res, 400, { error: tl('Invalid JSON request body') }); return true; }
  const { save = [], remove = [] } = isRecord(body) ? body : {};
  const ideas = Array.isArray(save) && save.length <= MAX_CHANGES ? save.map(parseIdea) : [undefined];
  if (!isRecord(body) || Object.keys(body).some(key => key !== 'save' && key !== 'remove') || ideas.includes(undefined)
    || !Array.isArray(remove) || remove.length > MAX_CHANGES || !remove.every(isPlaceId)) { sendJson(res, 400, { error: tl('Validation failed') }); return true; }
  store.changeIdeas(tripId, ideas as SavedIdea[], remove);
  sendJson(res, 200, { ideas: store.listIdeas(tripId) });
  return true;
}
