import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Track API', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const gpx = Buffer.from('<gpx><trk><trkseg><trkpt lat="1" lon="2"><time>2027-03-12T08:00:00Z</time></trkpt><trkpt lat="1.01" lon="2.01"><time>2027-03-12T08:10:00Z</time></trkpt></trkseg></trk></gpx>');

test('uploads, lists, downloads and deletes a GPX track over HTTP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-track-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/track`;
  const uploaded = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/gpx+xml' }, body: gpx });
  assert.equal(uploaded.status, 201);
  const track = await uploaded.json() as { id: string; distanceMetres: number; durationSeconds: number };
  assert.ok(track.distanceMetres > 1000);
  assert.equal(track.durationSeconds, 600);
  assert.equal((await (await fetch(endpoint)).json() as unknown[]).length, 1);
  const original = await fetch(endpoint + '/' + track.id + '/original');
  assert.equal(original.headers.get('content-type'), 'application/gpx+xml');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), gpx);
  assert.equal((await fetch(endpoint + '/' + track.id, { method: 'DELETE' })).status, 200);
});

test('rejects unsupported content types and malformed GPX', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-track-api-validation-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { tracks.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/track`;
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: gpx })).status, 415);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/gpx+xml' }, body: '<html/>' })).status, 400);
});
