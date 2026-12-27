import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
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
const image = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 30, g: 90, b: 150 } } }).png().toBuffer();

test('uploads, lists, downloads and deletes a photo over HTTP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/photos`;
  const uploaded = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png', 'x-trip-day-id': day.id }, body: image });
  assert.equal(uploaded.status, 201);
  const photo = await uploaded.json() as { id: string; dayId: string };
  assert.equal(photo.dayId, day.id);
  assert.equal((await (await fetch(endpoint)).json() as unknown[]).length, 1);
  const original = await fetch(endpoint + '/' + photo.id + '/original');
  assert.equal(original.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), image);
  const thumbnail = await fetch(endpoint + '/' + photo.id + '/thumbnail');
  assert.equal(thumbnail.status, 200);
  assert.equal(thumbnail.headers.get('content-type'), 'image/webp');
  assert.ok(Number(thumbnail.headers.get('content-length')) <= 512 * 1024);
  assert.ok((await thumbnail.arrayBuffer()).byteLength > 0);
  assert.equal(thumbnail.headers.get('cache-control'), 'private, no-cache', 'the browser asks each time whether it may still show it');
  const again = () => fetch(endpoint + '/' + photo.id + '/thumbnail', { headers: { 'if-none-match': thumbnail.headers.get('etag')! } });
  assert.deepEqual([(await again()).status, original.headers.get('cache-control')], [304, 'private, no-store']);
  const pin = (body: unknown) => fetch(endpoint + '/' + photo.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const pinned = await pin({ latitude: -38.5, longitude: 143.9 });
  assert.equal(pinned.status, 200);
  assert.equal((await pinned.json() as { id: string }).id, photo.id);
  const listed = (await (await fetch(endpoint)).json() as Array<{ latitude: number; longitude: number; placementMethod: string }>)[0];
  assert.deepEqual([listed.latitude, listed.longitude, listed.placementMethod], [-38.5, 143.9, 'manual'], 'pinned by hand');
  assert.equal((await pin({ latitude: 91, longitude: 0 })).status, 400, 'off the map');
  assert.equal((await pin({ latitude: -38, longitude: 143, dayId: 'x' })).status, 400, 'a day needs a stop');
  assert.equal((await pin({ latitude: -38, longitude: 143, dayId: day.id, stopId: 'x' })).status, 400, 'a stop of that day');
  const stop = trips.createStop({ name: 'Pier', category: 'attraction', location: { label: 'Pier', latitude: -38, longitude: 143 }, durationMinutes: 20, origin: 'manual' });
  trips.addStopToDay(day.id, stop.id, 1);
  assert.equal((await (await pin({ latitude: -38, longitude: 143, dayId: day.id, stopId: stop.id })).json() as { stopId: string }).stopId, stop.id);
  assert.equal((await pin([1, 2])).status, 400);
  assert.equal((await fetch(endpoint + '/no-such-photo', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ latitude: 1, longitude: 1 }) })).status, 404);
  assert.equal((await fetch(endpoint + '/' + photo.id, { method: 'DELETE' })).status, 200);
  assert.equal((await again()).status, 404, 'a kept copy of a deleted photo is not confirmed');
  const id = crypto.randomUUID(), send = (name: string) => fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png', 'x-photo-id': name }, body: image });
  assert.deepEqual([(await send(id)).status, (await send(id)).status, (await send('mine')).status], [201, 200, 400], 'sent again after a lost answer');
  assert.deepEqual((await (await fetch(endpoint)).json() as { id: string }[]).map(p => p.id), [id]);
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


test('encoded path separators cannot escape the opaque photo ID lookup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-photo-api-path-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), photos = openTripPhotoStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/photos`;
  const response = await fetch(endpoint + '/..%2F..%2Fetc%2Fpasswd/original');
  assert.equal(response.status, 404);
});
