import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';
import { parseGpxTrack } from './gpx.ts';
import { backupTripDatabase } from './backup.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Track test', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const gpx = Buffer.from('<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.01" lon="2.01"/></trkseg></trk></gpx>');

test('stores original GPX and parsed measurements in Trip database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-tracks-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), tracks = openTripTrackStore(path);
  t.after(() => { tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput()), parsed = parseGpxTrack(gpx);
  const created = tracks.create(trip.id, gpx, parsed);
  assert.equal(created.pointCount, 2);
  assert.equal(created.distanceMetres, parsed.distanceMetres);
  assert.deepEqual(Buffer.from(tracks.get(trip.id, created.id)!.data), gpx);
  assert.equal(tracks.latest(trip.id)?.id, created.id);
});

test('track originals are included in backups and cascade with trips', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-track-backup-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), tracks = openTripTrackStore(path);
  t.after(() => { tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput()), parsed = parseGpxTrack(gpx);
  const created = tracks.create(trip.id, gpx, parsed);
  const backup = backupTripDatabase(path, join(dir, 'backup.sqlite'));
  const restoredTrips = openTripStore(backup), restoredTracks = openTripTrackStore(backup);
  t.after(() => { restoredTracks.close(); restoredTrips.close(); });
  assert.deepEqual(Buffer.from(restoredTracks.get(trip.id, created.id)!.data), gpx);
  restoredTrips.delete(trip.id);
  assert.deepEqual(restoredTracks.list(trip.id), []);
});
