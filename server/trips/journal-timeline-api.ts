import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { JournalStore } from './journal-store.ts';
import type { TripPhotoStore } from './photo-store.ts';
import type { TripStore } from './store.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Returns a day-by-day journal projection without changing canonical trip, stop, photo or entry records. */
export async function handleTripJournalTimelineApi(
  req: IncomingMessage, res: ServerResponse, journals?: JournalStore, photos?: TripPhotoStore, trips?: TripStore,
): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/journal\/timeline$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (req.method !== 'GET') { send(res, 405, { error: tl('Method not allowed.') }); return true; }
  if (!journals || !photos || !trips) { send(res, 503, { error: tl('Trip journal timeline is unavailable.') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); }
  catch { send(res, 400, { error: tl('Invalid journal timeline address.') }); return true; }
  const trip = trips.get(tripId);
  if (!trip) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  const entries = journals.list(tripId);
  const photoItems = photos.list(tripId);
  const days = trips.listDays(tripId).map(day => {
    const routeLegs = trips.listRouteLegs(day.id);
    return {
      day,
      journalEntries: entries.filter(entry => entry.dayId === day.id),
      stops: trips.listDayStops(day.id),
      photos: photoItems.filter(photo => photo.dayId === day.id),
      routeLegs,
      routeSummary: {
        legCount: routeLegs.length,
        distanceMetres: routeLegs.reduce((sum, leg) => sum + leg.distanceMetres, 0),
        drivingSeconds: routeLegs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
      },
    };
  });
  send(res, 200, {
    trip,
    days,
    unassignedJournalEntries: entries.filter(entry => !entry.dayId),
    unassignedPhotos: photoItems.filter(photo => !photo.dayId),
  });
  return true;
}
