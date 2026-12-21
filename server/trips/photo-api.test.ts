import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Photo API', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const image = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);

test('uploads, lists, downloads and deletes a photo over HTTP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/photos`;
  const uploaded = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-trip-day-id': day.id }, body: image });
  assert.equal(uploaded.status, 201);
  const photo = await uploaded.json() as { id: string; dayId: string };
  assert.equal(photo.dayId, day.id);
  assert.equal((await (await fetch(endpoint)).json() as unknown[]).length, 1);
  const original = await fetch(endpoint + '/' + photo.id + '/original');
  assert.equal(original.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), image);
  assert.equal((await fetch(endpoint + '/' + photo.id, { method: 'DELETE' })).status, 200);
});

test('rejects a day belonging to another trip and unsupported file bytes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-api-validation-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), first = trips.create(tripInput()), second = trips.create(tripInput());
  const day = trips.createDay(second.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${first.id}/photos`;
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-trip-day-id': day.id }, body: image })).status, 400);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/svg+xml' }, body: Buffer.from('<svg/>') })).status, 400);
});
