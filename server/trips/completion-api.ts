import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { buildTripCompletionOutcome, type TripCompletionInput } from './completion.ts';
import type { TripCompletionStore } from './completion-store.ts';
import type { TripTrackStore } from './track-store.ts';
import type { TripStore } from './store.ts';
import type { TripSnapshot } from './model.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new RangeError('Trip lifecycle request is too large.');
    chunks.push(buffer);
  }
  if (!size) return {};
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new TypeError('Trip lifecycle request must contain valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Trip lifecycle request must contain valid JSON.');
  return value as Record<string, unknown>;
}
const validTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
function snapshotOf(trips: TripStore, tripId: string): TripSnapshot | undefined {
  const trip = trips.get(tripId);
  if (!trip) return undefined;
  return { trip, days: trips.listDays(tripId).map(day => ({
    day, stops: trips.listDayStops(day.id), routeLegs: trips.listRouteLegs(day.id),
  })) };
}
function phase(state: { startedAt?: string; completedAt?: string }): 'planned' | 'underway' | 'completed' {
  return state.completedAt ? 'completed' : state.startedAt ? 'underway' : 'planned';
}

/** Completion routes run after normal sign-in middleware and never alter the planned stop list. */
export async function handleTripCompletionApi(req: IncomingMessage, res: ServerResponse, completions?: TripCompletionStore, trips?: TripStore, tracks?: TripTrackStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/(lifecycle|start|complete|reopen)$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (!completions || !trips) { send(res, 503, { error: tl('Trip completion is unavailable.') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { send(res, 400, { error: tl('Invalid lifecycle address.') }); return true; }
  const trip = trips.get(tripId);
  if (!trip) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  const action = match[2];
  try {
    if (action === 'lifecycle' && req.method === 'GET') {
      const state = completions.get(tripId);
      const currentPhase = trip.status === 'archived' ? 'archived' : trip.status === 'completed' ? 'completed' : phase(state);
      send(res, 200, { phase: currentPhase, ...state, history: completions.history(tripId) });
      return true;
    }
    if (action === 'start' && req.method === 'POST') {
      if (trip.status === 'archived') { send(res, 409, { error: tl('Archived trips cannot be started.') }); return true; }
      if (trip.status === 'completed') { send(res, 409, { error: tl('Completed trips must be reopened before starting again.') }); return true; }
      const body = await readBody(req);
      const startedAt = body.actualStartedAt ?? new Date().toISOString();
      if (!validTimestamp(startedAt)) { send(res, 400, { error: tl('Actual start time must be a valid ISO 8601 timestamp.') }); return true; }
      const reading = body.startOdometer, unit = body.odometerUnit ?? 'km';
      if (reading !== undefined && (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0 || reading > 10_000_000)) { send(res, 400, { error: tl('Odometer reading must be a number of zero or more.') }); return true; }
      if (unit !== 'km' && unit !== 'mi') { send(res, 400, { error: tl('Odometer unit must be km or mi.') }); return true; }
      const state = completions.start(tripId, startedAt, reading === undefined ? undefined : { reading, unit });
      send(res, 200, { phase: phase(state), ...state });
      return true;
    }
    if (action === 'complete' && req.method === 'POST') {
      const state = completions.get(tripId);
      if (trip.status === 'archived') { send(res, 409, { error: tl('Archived trips cannot be completed.') }); return true; }
      if (trip.status === 'completed' || state.completedAt) { send(res, 409, { error: tl('Trip is already completed; reopen it before completing again.') }); return true; }
      const snapshot = snapshotOf(trips, tripId);
      if (!snapshot) { send(res, 404, { error: tl('Trip not found.') }); return true; }
      const body = await readBody(req) as TripCompletionInput;
      const completedAt = body.completedAt ?? new Date().toISOString();
      const latestTrack = tracks?.latest(tripId);
      // The start reading was taken when the trip started; finishing only asks for the one at the end.
      const fromStart = body.endOdometer !== undefined && body.startOdometer === undefined && state.startOdometer !== undefined
        ? { startOdometer: state.startOdometer, odometerUnit: state.odometerUnit } : {};
      const input: TripCompletionInput = {
        ...fromStart, ...body, completedAt,
        ...(body.trackDistanceMetres === undefined && latestTrack ? { trackDistanceMetres: latestTrack.distanceMetres } : {}),
        ...(body.actualStartedAt || state.startedAt || latestTrack?.startedAt ? { actualStartedAt: body.actualStartedAt ?? state.startedAt ?? latestTrack?.startedAt } : {}),
        actualEndedAt: body.actualEndedAt ?? latestTrack?.endedAt ?? completedAt,
      };
      const outcome = buildTripCompletionOutcome(snapshot, input);
      const revision = trips.createRevision(tripId, 'Trip completed');
      const next = completions.complete(tripId, outcome, revision.id);
      const currentTrip = trips.get(tripId);
      if (currentTrip) trips.update({ ...currentTrip, status: 'completed', updatedAt: new Date().toISOString() });
      send(res, 200, { phase: phase(next), ...next, revisionId: revision.id });
      return true;
    }
    if (action === 'reopen' && req.method === 'POST') {
      const state = completions.get(tripId);
      if (trip.status !== 'completed' && !state.completedAt) { send(res, 409, { error: tl('Trip is not completed.') }); return true; }
      completions.reopen(tripId);
      const currentTrip = trips.get(tripId);
      if (currentTrip) trips.update({ ...currentTrip, status: 'planned', updatedAt: new Date().toISOString() });
      send(res, 200, { phase: 'planned', history: completions.history(tripId) });
      return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    const status = error instanceof RangeError || error instanceof TypeError ? 400 : 500;
    send(res, status, { error: status < 500 && error instanceof Error ? error.message : tl('Trip lifecycle request failed.') });
  }
  return true;
}
