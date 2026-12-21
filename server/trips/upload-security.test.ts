import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { createHandler } from '../app.ts';
import { backupTripDatabase } from './backup.ts';
import { parseGpxTrack } from './gpx.ts';
import { MAX_PHOTO_STORAGE_BYTES, MAX_PHOTOS_PER_TRIP } from './photo-api.ts';
import { readJpegExif } from './photo-metadata.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { createPhotoThumbnail } from './photo-thumbnail.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import { openTripStore } from './store.ts';
import { MAX_TRACKS_PER_TRIP } from './track-api.ts';
import { openTripTrackStore } from './track-store.ts';
import { parseTripCreate } from './validation.ts';

// A small deterministic random source, so a failing case can be found again.
function random(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32); }
const tripInput = () => { const r = parseTripCreate({ name: 'Uploads', startLocation: { label: 'S', latitude: 0, longitude: 0 } }); if (!r.ok) throw new Error('bad input'); return r.value; };
const jpeg = () => sharp({ create: { width: 64, height: 48, channels: 3, background: 'teal' } }).jpeg()
  .withExif({ IFD0: { Make: 'TestCam' }, IFD2: { DateTimeOriginal: '2027:01:10 12:00:00', OffsetTimeOriginal: '+11:00' } }).toBuffer();

async function serve(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-uploads-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('no port');
  return { path, trips, photos, tracks, trip, base: `http://127.0.0.1:${address.port}/api/trips/${trip.id}` };
}

test('photos are served back so a browser never runs or sniffs them', async t => {
  const { base } = await serve(t);
  const photo = await (await fetch(base + '/photos', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: await jpeg() })).json() as { id: string };
  for (const part of ['/original', '/thumbnail']) {
    const res = await fetch(base + '/photos/' + photo.id + part);
    assert.equal(res.status, 200, part);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', part);
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox", part);
    assert.match(res.headers.get('content-type') ?? '', /^image\//, part);
  }
  assert.match((await fetch(base + '/photos/' + photo.id + '/original')).headers.get('content-disposition') ?? '', new RegExp(`^inline; filename="${photo.id}\\.jpg"$`), 'an opaque name');
});

test('a trip holds a limited number of photos and tracks, and the server a limited total', async t => {
  const { path, base, trip } = await serve(t);
  const db = new DatabaseSync(path);
  const fill = (count: number, bytes: number) => db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO trip_photos (id, trip_id, mime_type, byte_length, sha256, placement_method, uploaded_at, data)
    SELECT 'filler-' || ? || '-' || i, ?, 'image/png', ?, 'x', 'unassigned', '2027-01-01', x'00' FROM n`).run(count, bytes, trip.id, bytes);
  const upload = async () => fetch(base + '/photos', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: await jpeg() });

  fill(1, MAX_PHOTO_STORAGE_BYTES);
  const full = await upload();
  assert.equal(full.status, 413, 'the server is full');
  assert.match((await full.json() as { error: string }).error, /storage on this server is full/);
  db.prepare("DELETE FROM trip_photos WHERE id LIKE 'filler-%'").run();

  fill(MAX_PHOTOS_PER_TRIP - 1, 1);
  assert.equal((await upload()).status, 201, 'the last one that fits');
  assert.equal((await upload()).status, 413, 'one too many for this trip');

  const gpx = '<gpx><trk><trkseg><trkpt lat="0" lon="0"></trkpt><trkpt lat="0.01" lon="0.01"></trkpt></trkseg></trk></gpx>';
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO trip_tracks (id, trip_id, point_count, segment_count, distance_metres, uploaded_at, data) SELECT 'track-' || i, ?, 2, 1, 1, '2027-01-01', x'00' FROM n`).run(MAX_TRACKS_PER_TRIP, trip.id);
  assert.equal((await fetch(base + '/track', { method: 'POST', headers: { 'content-type': 'application/gpx+xml' }, body: gpx })).status, 413);
  db.close();
});

test('a removed photo or track leaves no copy of its bytes in the database file', async t => {
  const { path, base, photos, tracks, trip } = await serve(t);
  const marker = Buffer.from('LOCATION-MARKER-'.repeat(8));
  const png = Buffer.concat([await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer(), marker]);
  const photo = await (await fetch(base + '/photos', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png })).json() as { id: string };
  const gpx = `<gpx><trk><trkseg><trkpt lat="-38.123456" lon="144.654321"></trkpt><trkpt lat="-38.2" lon="144.7"></trkpt></trkseg></trk><!--${marker}--></gpx>`;
  const track = tracks.create(trip.id, Buffer.from(gpx), parseGpxTrack(gpx));
  assert.equal((await fetch(base + '/photos/' + photo.id, { method: 'DELETE' })).status, 200);
  assert.ok(tracks.delete(trip.id, track.id));
  const check = new DatabaseSync(path); check.exec('PRAGMA wal_checkpoint(TRUNCATE)'); check.close();
  for (const file of [path, path + '-wal']) if (existsSync(file)) assert.equal(readFileSync(file).includes(marker), false, file);
  const backup = join(path, '..', 'backup.sqlite');
  backupTripDatabase(path, backup);
  assert.equal(readFileSync(backup).includes(marker), false, 'nor in a backup');
  assert.equal(statSync(backup).mode & 0o777, 0o600, 'the backup is private to its owner');
});

test('broken and hostile image files are rejected without crashing or hanging', async () => {
  const good = await jpeg(), next = random(7), started = Date.now();
  for (let i = 0; i < 150; i++) {
    const bad = Buffer.from(good.subarray(0, next() < 0.3 ? Math.floor(next() * good.length) : good.length));
    for (let flips = 1 + Math.floor(next() * 20); flips > 0; flips--) bad[Math.floor(next() * bad.length)] = Math.floor(next() * 256);
    const exif = readJpegExif(bad);
    assert.ok(exif === undefined || typeof exif === 'object');
    try { validatePhotoUpload(bad, 'image/jpeg'); } catch (error) { assert.ok(error instanceof TypeError || error instanceof RangeError); }
    try { await createPhotoThumbnail(bad); } catch (error) { assert.ok(error instanceof TypeError, String(error)); }
  }
  // A tiny PNG that claims to be 60,000 pixels square: refused before it is decoded.
  const png = Buffer.from(await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer());
  png.writeUInt32BE(60000, 16); png.writeUInt32BE(60000, 20); png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  await assert.rejects(createPhotoThumbnail(png), TypeError);
  assert.ok(Date.now() - started < 30_000, 'finished in reasonable time');
});

test('broken and hostile GPX files are rejected without crashing or hanging', () => {
  const good = '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="-38.1" lon="144.1"><time>2027-01-10T00:00:00Z</time></trkpt><trkpt lat="-38.2" lon="144.2"><time>2027-01-10T00:10:00Z</time></trkpt></trkseg></trk></gpx>';
  const next = random(11), started = Date.now();
  for (let i = 0; i < 300; i++) {
    const chars = [...good];
    for (let flips = 1 + Math.floor(next() * 10); flips > 0; flips--) chars[Math.floor(next() * chars.length)] = String.fromCharCode(32 + Math.floor(next() * 95));
    try { parseGpxTrack(chars.join('')); } catch (error) { assert.ok(error instanceof TypeError || error instanceof RangeError, String(error)); }
  }
  for (const hostile of ['<!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx/>', '<gpx>' + '<trkseg>'.repeat(50_000) + '</gpx>', '<gpx><trkpt lat="1e400" lon="0"></trkpt></gpx>'])
    assert.throws(() => parseGpxTrack(hostile));
  assert.ok(Date.now() - started < 10_000, 'finished in reasonable time');
});
