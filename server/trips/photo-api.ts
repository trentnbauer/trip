import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { readImageExif } from './photo-metadata.ts';
import { createPhotoThumbnail, PHOTO_THUMBNAIL_MIME_TYPE } from './photo-thumbnail.ts';
import { matchPhotoPlacement } from './photo-placement.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import type { TripPhotoStore, PhotoPlacementMethod } from './photo-store.ts';
import type { TripStore } from './store.ts';
import type { TripTrackStore } from './track-store.ts';
import { takeClientId } from './client-id.ts';
import { gpxSegments } from './gpx.ts';
import { photoInstant, trackPositionAt } from './photo-track.ts';
import { tripTimeZone } from './trip-zone.ts';

const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTOS_PER_TRIP = 2000;
export const MAX_PHOTO_STORAGE_BYTES = 20 * 1024 ** 3;
// Photos are served as uploaded: never sniffed, never run as a page, never framed.
const IMAGE_HEADERS = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-origin' };
function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function readPhoto(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BYTES) throw new RangeError('Photo upload is too large.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

/** A hand-placed position: a plain JSON object with latitude and longitude on the map, and the day and stop when a stop was chosen. */
async function readPlacement(req: IncomingMessage): Promise<{ latitude: number; longitude: number; dayId?: string; stopId?: string } | undefined> {
  if (header(req, 'content-type')?.split(';', 1)[0].toLowerCase() !== 'application/json') return undefined;
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 1000) return undefined; }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return undefined; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const { latitude, longitude, dayId, stopId, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length || typeof latitude !== 'number' || typeof longitude !== 'number'
    || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  if (dayId === undefined && stopId === undefined) return { latitude, longitude };
  return typeof dayId === 'string' && typeof stopId === 'string' ? { latitude, longitude, dayId, stopId } : undefined;
}

function visitedStops(trips: TripStore, tripId: string) {
  return trips.listDays(tripId).flatMap(day => trips.listDayStops(day.id)
    .filter(item => !!item.association.visitedAt)
    .map(item => ({ tripDayId: day.id, stopId: item.stop.id, latitude: item.stop.location.latitude,
      longitude: item.stop.location.longitude, visitedAt: item.association.visitedAt })));
}

/** A photo this long after a visit was marked is taken to be at that stop; a little before too, as Trip marks one after 2 minutes there. */
const VISIT_BEFORE_MS = 5 * 60_000, VISIT_AFTER_MS = 30 * 60_000;
/**
 * Places photos that have a time but no position where a recorded track was at that time, and at a
 * visited stop when that spot is next to one. With no track then, at the stop visited around that time. Run on every list, so a later track or time zone reaches older photos.
 * shortcut: re-reads the tracks around them on each list while timed photos stay unplaced; keep a placement pass per track if that gets slow.
 */
function placeFromTrack(photos: TripPhotoStore, trips: TripStore, tracks: TripTrackStore | undefined, tripId: string): void {
  const waiting = photos.list(tripId).filter(photo => photo.placementMethod === 'unassigned' && photo.latitude === undefined && photo.takenAt);
  if (!waiting.length) return;
  const trip = trips.get(tripId), timeZone = trip && tripTimeZone(trip), stops = visitedStops(trips, tripId), placed = new Set<string>();
  const timed = waiting.flatMap(photo => { const time = photoInstant(photo.takenAt, timeZone); return time === undefined ? [] : [{ photo, time }]; });
  for (const { id, startedAt, endedAt } of tracks?.list(tripId) ?? []) {
    if (!startedAt || !endedAt) continue;
    const during = timed.filter(({ photo, time }) => !placed.has(photo.id) && time >= Date.parse(startedAt) && time <= Date.parse(endedAt));
    const track = during.length ? tracks!.get(tripId, id) : undefined;
    if (!track) continue;
    const segments = gpxSegments(track.data);
    for (const { photo, time } of during) {
      const at = trackPositionAt(segments, time);
      if (!at) continue;
      const near = matchPhotoPlacement(at, stops);
      photos.place(tripId, photo.id, near.kind === 'stop' && (!photo.dayId || photo.dayId === near.tripDayId) ? { ...at, dayId: near.tripDayId, stopId: near.stopId } : at, 'track');
      placed.add(photo.id);
    }
  }
  for (const { photo, time } of timed) {
    if (placed.has(photo.id)) continue;
    const at = stops.map(stop => ({ stop, after: time - Date.parse(stop.visitedAt!) }))
      .filter(({ stop, after }) => after >= -VISIT_BEFORE_MS && after <= VISIT_AFTER_MS && (!photo.dayId || photo.dayId === stop.tripDayId))
      .sort((a, b) => Math.abs(a.after) - Math.abs(b.after))[0]?.stop;
    if (at) photos.place(tripId, photo.id, { latitude: at.latitude, longitude: at.longitude, dayId: at.tripDayId, stopId: at.stopId }, 'track');
  }
}

/** Photo routes run after normal sign-in middleware. Uploads are raw image bodies, not multipart forms. */
export async function handleTripPhotoApi(req: IncomingMessage, res: ServerResponse, photos?: TripPhotoStore, trips?: TripStore, tracks?: TripTrackStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/photos(?:\/([^/]+)(\/(?:original|thumbnail))?)?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (!photos || !trips) { send(res, 503, { error: tl('Trip photos are unavailable.') }); return true; }
  let tripId: string, photoId: string | undefined;
  try { tripId = decodeURIComponent(match[1]); photoId = match[2] ? decodeURIComponent(match[2]) : undefined; }
  catch { send(res, 400, { error: tl('Invalid photo address.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  try {
    if (!photoId && req.method === 'GET') {
      try { placeFromTrack(photos, trips, tracks, tripId); } catch { /* a track that no longer parses leaves photos where they are */ }
      send(res, 200, photos.list(tripId)); return true;
    }
    if (!photoId && req.method === 'POST') {
      // The app names its photos, so one sent again because the answer never came back is kept once.
      const sentId = header(req, 'x-photo-id'), newId = sentId === undefined ? undefined : takeClientId({ id: sentId });
      const sent = newId && photos.about(tripId, newId);
      if (sent) { req.resume(); send(res, 200, sent); return true; }
      const usage = photos.usage(tripId);
      if (usage.tripPhotos >= MAX_PHOTOS_PER_TRIP) { send(res, 413, { error: tl('This trip already has {n} photos, the most one trip can hold.', { n: MAX_PHOTOS_PER_TRIP }) }); return true; }
      if (usage.totalBytes >= MAX_PHOTO_STORAGE_BYTES) { send(res, 413, { error: tl('Photo storage on this server is full. Remove some photos first.') }); return true; }
      const data = await readPhoto(req);
      const upload = validatePhotoUpload(data, header(req, 'content-type'), MAX_BYTES);
      const metadata = readImageExif(data);
      let dayId = header(req, 'x-trip-day-id'), stopId = header(req, 'x-trip-stop-id');
      if (dayId && !trips.getDay(tripId, dayId)) { send(res, 400, { error: tl('Photo day must belong to this trip.') }); return true; }
      if (stopId && (!dayId || !trips.listDayStops(dayId).some(item => item.stop.id === stopId))) {
        send(res, 400, { error: tl('Photo stop must belong to the selected day.') }); return true;
      }
      // Added to a day only, a photo still finds its place on that day by its camera position or the recorded track.
      let placementMethod: PhotoPlacementMethod = stopId ? 'manual' : 'unassigned';
      if (!stopId && metadata.latitude !== undefined && metadata.longitude !== undefined) {
        const placement = matchPhotoPlacement({ latitude: metadata.latitude, longitude: metadata.longitude }, visitedStops(trips, tripId));
        if (placement.kind === 'stop' && (!dayId || placement.tripDayId === dayId)) { dayId = placement.tripDayId; stopId = placement.stopId; placementMethod = 'gps'; }
      }
      const thumbnail = await createPhotoThumbnail(data);
      const photo = photos.create({ tripId, dayId, stopId, upload, metadata, data, thumbnail, placementMethod }, newId);
      send(res, 201, photo); return true;
    }
    if (photoId && match[3] === '/thumbnail' && req.method === 'GET') {
      // The browser may keep it but asks each time, so it is only shown to someone who can still open the trip. A photo's picture never changes.
      const kept = { ...IMAGE_HEADERS, 'cache-control': 'private, no-cache', etag: `"${photoId}"` };
      if (req.headers['if-none-match'] === kept.etag && photos.about(tripId, photoId)) { res.writeHead(304, kept).end(); return true; }
      const thumbnail = photos.getThumbnail(tripId, photoId);
      if (!thumbnail) { send(res, 404, { error: tl('Photo not found.') }); return true; }
      res.writeHead(200, { 'content-type': PHOTO_THUMBNAIL_MIME_TYPE, 'content-length': thumbnail.byteLength, ...kept });
      res.end(Buffer.from(thumbnail)); return true;
    }
    if (photoId && match[3] === '/original' && req.method === 'GET') {
      const photo = photos.get(tripId, photoId);
      if (!photo) { send(res, 404, { error: tl('Photo not found.') }); return true; }
      res.writeHead(200, { 'content-type': photo.mimeType, 'content-length': photo.byteLength, ...IMAGE_HEADERS,
        'content-disposition': `inline; filename="${photo.id}.${photo.mimeType === 'image/jpeg' ? 'jpg' : photo.mimeType === 'image/png' ? 'png' : 'webp'}"` });
      res.end(Buffer.from(photo.data)); return true;
    }
    if (photoId && !match[3] && req.method === 'GET') {
      const photo = photos.about(tripId, photoId);
      if (!photo) { send(res, 404, { error: tl('Photo not found.') }); return true; }
      send(res, 200, photo); return true;
    }
    if (photoId && !match[3] && req.method === 'PATCH') {
      const body = await readPlacement(req);
      if (!body) { send(res, 400, { error: tl('Validation failed') }); return true; }
      if (body.stopId && !(trips.getDay(tripId, body.dayId!) && trips.listDayStops(body.dayId!).some(item => item.stop.id === body.stopId))) {
        send(res, 400, { error: tl('Photo stop must belong to the selected day.') }); return true;
      }
      const photo = photos.place(tripId, photoId, body);
      if (!photo) { send(res, 404, { error: tl('Photo not found.') }); return true; }
      send(res, 200, photo); return true;
    }
    if (photoId && !match[3] && req.method === 'DELETE') {
      if (!photos.delete(tripId, photoId)) { send(res, 404, { error: tl('Photo not found.') }); return true; }
      send(res, 200, { deleted: true }); return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    const status = error instanceof RangeError ? 413 : error instanceof TypeError ? 400 : 500;
    send(res, status, { error: status < 500 && error instanceof Error ? error.message : tl('Photo upload failed.') });
  }
  return true;
}
