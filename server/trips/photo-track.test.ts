import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { createHandler } from '../app.ts';
import { gpxSegments, parseGpxTrack } from './gpx.ts';
import { readJpegExif } from './photo-metadata.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { photoInstant, trackPositionAt } from './photo-track.ts';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';
import { parseTripCreate } from './validation.ts';
import { parseTripUpdate } from './update-validation.ts';

// Torquay to Lorne, 10:25 to 10:35 Melbourne summer time (UTC+11), then a gap with no logging.
const gpx = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>
<trkpt lat="-38.33" lon="144.32"><time>2027-01-09T23:25:00Z</time></trkpt>
<trkpt lat="-38.54" lon="143.97"><time>2027-01-09T23:35:00Z</time></trkpt>
<trkpt lat="-38.75" lon="143.67"><time>2027-01-10T03:00:00Z</time></trkpt>
</trkseg></trk></gpx>`;

test('reads a camera clock as an instant, using its own offset or the trip time zone', () => {
  assert.equal(photoInstant('2027-01-10T10:30:00+11:00'), Date.parse('2027-01-09T23:30:00Z'));
  assert.equal(photoInstant('2027-01-10T10:30:00'), undefined, 'no zone, no guess');
  assert.equal(photoInstant('2027-01-10T10:30:00', 'Australia/Melbourne'), Date.parse('2027-01-09T23:30:00Z'), 'summer time');
  assert.equal(photoInstant('2027-07-10T10:30:00', 'Australia/Melbourne'), Date.parse('2027-07-10T00:30:00Z'), 'winter time');
  assert.equal(photoInstant('2027-03-14T01:30:00', 'America/New_York'), Date.parse('2027-03-14T06:30:00Z'));
});

test('finds where the track was at a time, and refuses long unlogged gaps', () => {
  const segments = gpxSegments(gpx);
  const middle = trackPositionAt(segments, Date.parse('2027-01-09T23:30:00Z'))!;
  assert.deepEqual([middle.latitude.toFixed(3), middle.longitude.toFixed(3)], ['-38.435', '144.145']);
  assert.deepEqual(trackPositionAt(segments, Date.parse('2027-01-09T23:35:00Z')), { latitude: -38.54, longitude: 143.97 });
  assert.equal(trackPositionAt(segments, Date.parse('2027-01-10T01:00:00Z')), undefined, 'three hours and 35 km with no points');
  assert.equal(trackPositionAt(segments, Date.parse('2027-01-09T22:00:00Z')), undefined, 'before the track');
  assert.equal(trackPositionAt(segments, Date.parse('2027-01-10T04:00:00Z')), undefined, 'after the track');
  const parked = gpxSegments(gpx.replace('lat="-38.75" lon="143.67"', 'lat="-38.541" lon="143.971"'));
  assert.ok(trackPositionAt(parked, Date.parse('2027-01-10T01:00:00Z')), 'a long stop in one place still counts');
});

test('reads the camera offset when it wrote one', async () => {
  const jpeg = (offset?: string) => sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg()
    .withExif({ IFD2: { DateTimeOriginal: '2027:01:10 10:15:00', ...(offset ? { OffsetTimeOriginal: offset } : {}) } }).toBuffer();
  assert.equal(readJpegExif(await jpeg('+11:00'))?.takenAt, '2027-01-10T10:15:00+11:00');
  assert.equal(readJpegExif(await jpeg())?.takenAt, '2027-01-10T10:15:00');
  assert.equal(readJpegExif(await jpeg('junk'))?.takenAt, '2027-01-10T10:15:00');
  // A Pixel photo passed on by an app has only the date it was written, with its own offset tag.
  const written = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg()
    .withExif({ IFD0: { DateTime: '2026:12:24 13:39:36' }, IFD2: { OffsetTime: '+11:00' } }).toBuffer();
  assert.equal(readJpegExif(written)?.takenAt, '2026-12-24T13:39:36+11:00');
});

test('a trip time zone is optional, checked, and can be cleared', () => {
  const base = { name: 'Zones', startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 } };
  const made = parseTripCreate({ ...base, preferences: { timeZone: 'Australia/Melbourne' } });
  assert.ok(made.ok); assert.equal(made.value.preferences.timeZone, 'Australia/Melbourne');
  assert.equal(parseTripCreate({ ...base, preferences: { timeZone: 'Mars/Olympus' } }).ok, false);
  assert.equal(parseTripCreate({ ...base, preferences: {} }).ok && 'timeZone' in parseTripCreate({ ...base, preferences: {} }), false);
  const trip = { ...made.value, id: 't', status: 'draft' as const, createdAt: '', updatedAt: '' };
  const cleared = parseTripUpdate({ preferences: { timeZone: null } }, trip);
  assert.ok(cleared.ok, JSON.stringify(cleared)); assert.equal(cleared.value.preferences.timeZone, undefined);
});

test('places timed photos without a position on the recorded track, once the trip has a time zone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-track-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), tracks = openTripTrackStore(path);
  const parsed = parseTripCreate({ name: 'Coast', startDate: '2027-01-10', startLocation: { label: 'Torquay', latitude: -38.33, longitude: 144.32 }, preferences: { timeZone: 'Asia/Tokyo' } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(parsed.value);
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-01-10', startLocation: null, endLocation: null, notes: '' });
  const add = (takenAt: string) => photos.create({ tripId: trip.id, upload: { mimeType: 'image/png', byteLength: 1, sha256: 'x' } as never,
    metadata: { takenAt }, data: new Uint8Array([1]), placementMethod: 'unassigned' });
  const onRoad = add('2027-01-10T10:30:00'), atLorne = add('2027-01-10T10:35:00'), inGap = add('2027-01-10T12:00:00');
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const list = async () => new Map((await (await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/photos`)).json() as Array<{ id: string; latitude?: number; placementMethod: string; stopId?: string }>).map(p => [p.id, p]));

  tracks.create(trip.id, Buffer.from(gpx), parseGpxTrack(gpx));
  const nextDay = gpx.replaceAll('2027-01-10', '2027-01-11').replaceAll('2027-01-09', '2027-01-10');
  tracks.create(trip.id, Buffer.from(nextDay), parseGpxTrack(nextDay));
  assert.equal((await list()).get(onRoad.id)?.placementMethod, 'unassigned', 'not on the track in the zone chosen by hand');

  const lorne = trips.createStop({ name: 'Lorne', category: 'beach', durationMinutes: 30, location: { label: 'Lorne', latitude: -38.54, longitude: 143.97 }, notes: '', origin: 'manual' } as never);
  trips.addStopToDay(day.id, lorne.id, 1); trips.setStopVisited(day.id, lorne.id, true);
  const setZone = async (timeZone: string | null) => assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}`,
    { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preferences: { timeZone } }) })).status, 200);
  await setZone(null);
  const placed = await list();
  assert.deepEqual([placed.get(onRoad.id)?.placementMethod, placed.get(onRoad.id)?.latitude?.toFixed(3)], ['track', '-38.435']);
  assert.deepEqual([placed.get(atLorne.id)?.placementMethod, placed.get(atLorne.id)?.stopId], ['track', lorne.id], 'next to a visited stop');
  assert.equal(placed.get(inGap.id)?.placementMethod, 'unassigned');

  await setZone('Asia/Tokyo');
  const moved = (await list()).get(atLorne.id);
  assert.deepEqual([moved?.placementMethod, moved?.latitude, moved?.stopId], ['unassigned', undefined, undefined], 'a new zone takes back what the old one placed');
  const beforeTokyo = trips.listRevisions(trip.id).sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/revisions/${beforeTokyo.id}/restore`, { method: 'POST' })).status, 200);
  assert.equal((await list()).get(atLorne.id)?.placementMethod, 'track', 'restoring an older version brings its zone back');

  photos.place(trip.id, onRoad.id, { latitude: -38, longitude: 144 });
  photos.place(trip.id, onRoad.id, { latitude: -39, longitude: 145 }, 'track');
  assert.equal((await list()).get(onRoad.id)?.latitude, -38, 'a track never moves a photo pinned by hand');
  await setZone('Asia/Tokyo');
  assert.equal((await list()).get(onRoad.id)?.latitude, -38, 'nor does a new time zone');
});

test('places timed photos at the stop visited around then when nothing was recorded', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-visit-')), path = join(dir, 'trips.sqlite'), trips = openTripStore(path), photos = openTripPhotoStore(path);
  const parsed = parseTripCreate({ name: 'Coast', startLocation: { label: 'Torquay', latitude: -38.33, longitude: 144.32 } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(parsed.value), day = trips.createDay(trip.id, { dayNumber: 1, startLocation: null, endLocation: null, notes: '' } as never), other = trips.createDay(trip.id, { dayNumber: 2, startLocation: null, endLocation: null, notes: '' } as never);
  const [lorne, apollo] = [['Lorne', -38.54, 143.97, '02:00'], ['Apollo Bay', -38.75, 143.67, '02:20']].map(([name, latitude, longitude, at], i) => {
    const stop = trips.createStop({ name, category: 'beach', durationMinutes: 30, location: { label: name, latitude, longitude }, notes: '', origin: 'manual' } as never);
    trips.addStopToDay(day.id, stop.id, i + 1); trips.setStopVisited(day.id, stop.id, true, `2026-01-10T${at}:00Z`);
    return stop;
  });
  const add = (takenAt: string, dayId?: string) => photos.create({ tripId: trip.id, dayId, upload: { mimeType: 'image/png', byteLength: 1, sha256: 'x' } as never, metadata: { takenAt }, data: new Uint8Array([1]), placementMethod: 'unassigned' }).id;
  const ids = [add('2026-01-10T12:56:00'), add('2026-01-10T13:07:00+11:00'), add('2026-01-10T13:16:00'), add('2026-01-10T13:50:00'), add('2026-01-10T12:54:00'), add('2026-01-10T13:51:00'), add('2026-01-10T13:07:00', other.id)];
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const list = await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}/photos`)).json() as Array<{ id: string; stopId?: string; latitude?: number }>;
  assert.deepEqual(ids.map(id => list.find(p => p.id === id)!.stopId), [lorne.id, lorne.id, apollo.id, apollo.id, undefined, undefined, undefined], 'from 5 minutes before a visit to 30 after, the nearest one, on the day it was added to');
  assert.equal(list.find(p => p.id === ids[4])!.latitude, undefined);
});

test('an older photo table learns the track placement without losing photos', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-migrate-')), path = join(dir, 'trips.sqlite');
  try {
    const trips = openTripStore(path);
    const parsed = parseTripCreate({ name: 'Old', startLocation: { label: 'S', latitude: 0, longitude: 0 } });
    if (!parsed.ok) throw new Error('Test trip input is invalid.');
    const trip = trips.create(parsed.value); trips.close();
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE trip_photos (id TEXT PRIMARY KEY NOT NULL, trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      day_id TEXT, stop_id TEXT, mime_type TEXT NOT NULL, byte_length INTEGER NOT NULL, sha256 TEXT NOT NULL, taken_at TEXT,
      latitude REAL, longitude REAL, orientation INTEGER,
      placement_method TEXT NOT NULL CHECK (placement_method IN ('manual', 'gps', 'unassigned')), uploaded_at TEXT NOT NULL,
      data BLOB NOT NULL, thumbnail_data BLOB, thumbnail_byte_length INTEGER)`);
    db.prepare("INSERT INTO trip_photos VALUES ('p', ?, NULL, NULL, 'image/png', 1, 'x', NULL, NULL, NULL, NULL, 'unassigned', '2027-01-01', x'01', NULL, NULL)").run(trip.id);
    db.close();
    const photos = openTripPhotoStore(path);
    assert.equal(photos.place(trip.id, 'p', { latitude: 1, longitude: 2 }, 'track')?.placementMethod, 'track');
    assert.equal(photos.list(trip.id).length, 1);
    photos.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
