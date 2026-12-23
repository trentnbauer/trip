import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { takeClientId } from './client-id.ts';
import type { JournalStore } from './journal-store.ts';
import type { TripStore } from './store.ts';
import { validateJournalEntryInput } from './journal.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new RangeError('Journal request is too large.');
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new TypeError('Journal request must contain valid JSON.'); }
}

/** Journal routes run after the app's normal sign-in middleware. */
export async function handleTripJournalApi(req: IncomingMessage, res: ServerResponse, store?: JournalStore, trips?: TripStore): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = /^\/api\/trips\/([^/]+)\/journal(?:\/([^/]+))?$/.exec(url.pathname);
  if (!match) return false;
  if (!store || !trips) { send(res, 503, { error: tl('Trip journal is unavailable.') }); return true; }
  let tripId: string, entryId: string | undefined;
  try { tripId = decodeURIComponent(match[1]); entryId = match[2] ? decodeURIComponent(match[2]) : undefined; }
  catch { send(res, 400, { error: tl('Invalid journal address.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }

  try {
    if (!entryId && req.method === 'GET') {
      const query = url.searchParams.get('q');
      send(res, 200, query?.trim() ? store.search(tripId, query) : store.list(tripId));
      return true;
    }
    if (!entryId && req.method === 'POST') {
      const body = await readBody(req), id = takeClientId(body), input = validateJournalEntryInput(body);
      if (input.dayId && !trips.getDay(tripId, input.dayId)) { send(res, 400, { error: tl('Journal day must belong to this trip.') }); return true; }
      const again = id && store.update(tripId, id, input);
      if (again) send(res, 200, again); else send(res, 201, store.create(tripId, input, id));
      return true;
    }
    if (entryId && req.method === 'PATCH') {
      const current = store.get(tripId, entryId);
      if (!current) { send(res, 404, { error: tl('Journal entry not found.') }); return true; }
      const patch = await readBody(req);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Journal request must contain valid JSON.');
      const value = patch as Record<string, unknown>;
      const input = validateJournalEntryInput({
        dayId: value.dayId === null ? null : value.dayId ?? current.dayId,
        title: value.title === null ? '' : value.title ?? current.title,
        body: value.body ?? current.body,
        occurredAt: value.occurredAt ?? current.occurredAt,
      });
      if (input.dayId && !trips.getDay(tripId, input.dayId)) { send(res, 400, { error: tl('Journal day must belong to this trip.') }); return true; }
      send(res, 200, store.update(tripId, entryId, input)); return true;
    }
    if (entryId && req.method === 'DELETE') {
      if (!store.delete(tripId, entryId)) { send(res, 404, { error: tl('Journal entry not found.') }); return true; }
      send(res, 200, { deleted: true }); return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    const status = error instanceof RangeError ? 400 : error instanceof TypeError ? 400 : 500;
    send(res, status, { error: status < 500 && error instanceof Error ? error.message : tl('Journal request failed.') });
  }
  return true;
}
