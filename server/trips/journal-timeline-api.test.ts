import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openJournalStore } from './journal-store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Journal timeline', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const image = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);

test('returns journal entries, stop outcomes, photos and route totals grouped by day', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-timeline-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journals = openJournalStore(path), photos = openTripPhotoStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: 'Coastal day' });
  const stop = trips.createStop({ name: 'Lookout', category: 'scenic_lookout', location: { label: 'Lookout', latitude: -37.9, longitude: 145 },
    durationMinutes: 20, origin: 'manual' });
  trips.addStopToDay(day.id, stop.id, 1);
  trips.setStopVisited(day.id, stop.id, true);
  journals.create(trip.id, { dayId: day.id, title: 'Morning', body: 'Clear skies', occurredAt: '2027-03-12T08:00:00Z' });
  journals.create(trip.id, { title: 'Unassigned note', body: 'Add to a day later', occurredAt: '2027-03-12T09:00:00Z' });
  const upload = validatePhotoUpload(image, 'image/jpeg');
  photos.create({ tripId: trip.id, dayId: day.id, stopId: stop.id, upload, metadata: { takenAt: '2027-03-12T08:30:00' },
    data: image, placementMethod: 'manual' });
  photos.create({ tripId: trip.id, upload, metadata: {}, data: image, placementMethod: 'unassigned' });
  const server = createServer(createHandler({ tripStore: trips, journalStore: journals, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); journals.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/journal/timeline`);
  assert.equal(response.status, 200);
  const result = await response.json() as { days: Array<{ journalEntries: unknown[]; stops: Array<{ association: { visitedAt?: string } }>; photos: unknown[]; routeSummary: { legCount: number; distanceMetres: number } }>; unassignedJournalEntries: unknown[]; unassignedPhotos: unknown[] };
  assert.equal(result.days.length, 1);
  assert.equal(result.days[0].journalEntries.length, 1);
  assert.ok(result.days[0].stops[0].association.visitedAt);
  assert.equal(result.days[0].photos.length, 1);
  assert.deepEqual(result.days[0].routeSummary, { legCount: 0, distanceMetres: 0, drivingSeconds: 0 });
  assert.equal(result.unassignedJournalEntries.length, 1);
  assert.equal(result.unassignedPhotos.length, 1);
});

test('returns not found for an unknown trip', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-timeline-404-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journals = openJournalStore(path), photos = openTripPhotoStore(path);
  const server = createServer(createHandler({ tripStore: trips, journalStore: journals, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); journals.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/trips/missing/journal/timeline`)).status, 404);
});
