import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openTripStore } from './store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import { backupTripDatabase } from './backup.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Photo test', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const image = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);
const thumbnail = Buffer.from('small-webp-thumbnail');

test('stores original photo bytes and metadata in the Trip database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photos-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path);
  t.after(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const upload = validatePhotoUpload(image, 'image/jpeg');
  const created = photos.create({ tripId: trip.id, dayId: day.id, upload, metadata: { takenAt: '2027-03-12T08:00:00' }, data: image, thumbnail, placementMethod: 'manual' });
  assert.equal(created.dayId, day.id);
  assert.equal(created.mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(photos.get(trip.id, created.id)!.data), image);
  assert.equal(photos.list(trip.id).length, 1);
  assert.deepEqual(Buffer.from(photos.getThumbnail(trip.id, created.id)!), thumbnail);
});

test('photo originals are included in Trip backups and deleted with the trip', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-backup-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path);
  t.after(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput()), upload = validatePhotoUpload(image, 'image/jpeg');
  const photo = photos.create({ tripId: trip.id, upload, metadata: {}, data: image, thumbnail, placementMethod: 'unassigned' });
  const backup = backupTripDatabase(path, join(dir, 'backup.sqlite'));
  const restoredTrips = openTripStore(backup), restoredPhotos = openTripPhotoStore(backup);
  t.after(() => { restoredPhotos.close(); restoredTrips.close(); });
  assert.deepEqual(Buffer.from(restoredPhotos.get(trip.id, photo.id)!.data), image);
  assert.deepEqual(Buffer.from(restoredPhotos.getThumbnail(trip.id, photo.id)!), thumbnail);
  restoredTrips.delete(trip.id);
  assert.equal(restoredPhotos.list(trip.id).length, 0);
});

test('listing photos never reads the pictures, also in a database from before', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-list-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), trip = trips.create(tripInput());
  openTripPhotoStore(path).close();
  const db = new DatabaseSync(path);
  t.after(() => { db.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec('DROP INDEX trip_photos_list_idx; CREATE INDEX trip_photos_trip_time_idx ON trip_photos(trip_id, uploaded_at DESC)');
  const photos = openTripPhotoStore(path);
  const made = photos.create({ tripId: trip.id, upload: validatePhotoUpload(image, 'image/jpeg'), metadata: {}, data: image, thumbnail, placementMethod: 'unassigned' });
  assert.deepEqual(photos.list(trip.id), [made]);
  assert.deepEqual(photos.about(trip.id, made.id), made);
  photos.close();
  const plan = (sql: string) => (db.prepare('EXPLAIN QUERY PLAN ' + sql).all() as { detail: string }[]).map(row => row.detail).join();
  for (const sql of [`SELECT id, thumbnail_byte_length, latitude FROM trip_photos INDEXED BY trip_photos_list_idx WHERE trip_id = 'x' ORDER BY uploaded_at DESC, id ASC`,
    'SELECT SUM(byte_length + COALESCE(thumbnail_byte_length, 0)) FROM trip_photos']) assert.match(plan(sql), /COVERING INDEX trip_photos_list_idx/);
});
