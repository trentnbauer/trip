import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { drivenTracks } from './completion-api.ts';
import { openTripStore } from './store.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openTripTrackStore } from './track-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Completion API', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};

test('starts, completes and reopens a trip over HTTP while preserving the planned itinerary', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const stop = trips.createStop({ name: 'Lookout', category: 'scenic_lookout', location: { label: 'Lookout', latitude: -37.9, longitude: 145 }, durationMinutes: 20, origin: 'manual' });
  trips.addStopToDay(day.id, stop.id, 1);

  const original = trips.listDayStops(day.id);
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { tracks.close(); completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}`;
  const started = await fetch(endpoint + '/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actualStartedAt: '2027-03-12T08:00:00Z' }) });
  assert.equal((await started.json() as { phase: string }).phase, 'underway');
  const completed = await fetch(endpoint + '/complete', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endOdometer: 1010, startOdometer: 1000, odometerUnit: 'km', completedAt: '2027-03-13T18:00:00Z' }) });
  assert.equal(completed.status, 200);
  const result = await completed.json() as { phase: string; outcome: { distanceMetres: number; distanceSource: string; stops: Array<{ outcome: string }> } };
  assert.equal(result.phase, 'completed');
  assert.equal(result.outcome.distanceMetres, 10000);
  assert.equal(result.outcome.distanceSource, 'odometer');
  assert.deepEqual(result.outcome.stops.map(s => s.outcome), ['skipped']);
  assert.equal(trips.get(trip.id)?.status, 'completed');
  assert.deepEqual(trips.listDayStops(day.id), original);
  const reopened = await fetch(endpoint + '/reopen', { method: 'POST' });
  assert.equal((await reopened.json() as { phase: string }).phase, 'underway', 'it can be driven on');
  assert.equal(trips.get(trip.id)?.status, 'planned');
  const lifecycle = await (await fetch(endpoint + '/lifecycle')).json() as { history: unknown[] };
  assert.equal(lifecycle.history.length, 1);
});

test('rejects invalid completion distance and repeated completion', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-api-validation-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/complete`;
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trackDistanceMetres: -1 }) })).status, 400);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 200);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 409);
});

test('uses an uploaded GPX track for completion distance and actual times', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-track-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { tracks.close(); completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}`;
  const gpx = '<gpx><trk><trkseg><trkpt lat="1" lon="2"><time>2027-03-12T08:00:00Z</time></trkpt><trkpt lat="1.01" lon="2.01"><time>2027-03-12T08:10:00Z</time></trkpt></trkseg></trk></gpx>';
  assert.equal((await fetch(endpoint + '/track', { method: 'POST', headers: { 'content-type': 'application/gpx+xml' }, body: gpx })).status, 201);
  const response = await fetch(endpoint + '/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const result = await response.json() as { outcome: { distanceSource: string; distanceMetres: number; actualStartedAt?: string; actualEndedAt?: string } };
  assert.equal(response.status, 200);
  assert.equal(result.outcome.distanceSource, 'recorded_track');
  assert.ok(result.outcome.distanceMetres > 1000);
  assert.equal(result.outcome.actualStartedAt, '2027-03-12T08:00:00Z');
  assert.equal(result.outcome.actualEndedAt, '2027-03-12T08:10:00Z');
});

test('the odometer is read at the start when the trip starts, and only the end reading is asked for at the finish', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-api-odometer-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}`;
  const post = (path: string, body: unknown) => fetch(endpoint + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/start', { startOdometer: -5 })).status, 400);
  assert.equal((await post('/start', { startOdometer: 100, odometerUnit: 'furlong' })).status, 400);
  const started = await (await post('/start', { startOdometer: 1000, odometerUnit: 'mi' })).json() as { startOdometer: number; odometerUnit: string };
  assert.deepEqual([started.startOdometer, started.odometerUnit], [1000, 'mi']);
  const done = await (await post('/complete', { endOdometer: 1010 })).json() as { outcome: { distanceMetres: number; distanceSource: string } };
  assert.equal(done.outcome.distanceSource, 'odometer');
  assert.ok(Math.abs(done.outcome.distanceMetres - 16093.44) < 1);
  await post('/reopen', {});
  const life = await (await fetch(endpoint + '/lifecycle')).json() as { startOdometer?: number };
  assert.equal(life.startOdometer, 1000, 'a reopened trip keeps the reading it started with');
});

test('adds up a track for each day, without counting the same drive twice', () => {
  const track = (id: string, distanceMetres: number, startedAt?: string, endedAt?: string) => ({ id, tripId: 't', pointCount: 2, segmentCount: 1, uploadedAt: '', distanceMetres, startedAt, endedAt });
  const one = track('1', 100_000, '2027-03-12T08:00:00Z', '2027-03-12T12:00:00Z'), two = track('2', 50_000, '2027-03-13T08:00:00Z', '2027-03-13T10:00:00Z');
  const partOfOne = track('3', 30_000, '2027-03-12T09:00:00Z', '2027-03-12T10:00:00Z'), untimed = track('4', 9_000);
  assert.deepEqual(drivenTracks([untimed, partOfOne, two, one]), { distanceMetres: 150_000, startedAt: one.startedAt, endedAt: two.endedAt });
  assert.equal(drivenTracks([untimed, track('5', 7_000)])?.distanceMetres, 9_000, 'without times, the newest');
  assert.equal(drivenTracks([]), undefined);
});

test('the trip list says which trips are under way: started and not yet done', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-started-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path);
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips`;
  try {
    const trip = trips.create(tripInput());
    const started = async () => (await (await fetch(base)).json() as { started: Record<string, string> }).started;
    const post = (action: string, body: object) => fetch(`${base}/${trip.id}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.deepEqual(await started(), {});
    await post('start', { actualStartedAt: '2027-03-01T08:00:00Z' });
    assert.deepEqual(await started(), { [trip.id]: '2027-03-01T08:00:00Z' });
    assert.equal((await post('complete', { completedAt: '2027-03-02T18:00:00Z' })).status, 200);
    assert.deepEqual(await started(), {});
  } finally { server.close(); completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a track from before the trip was started doesn\'t stop it being finished', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-completion-old-track-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), completions = openTripCompletionStore(path), tracks = openTripTrackStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, completionStore: completions, trackStore: tracks })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { tracks.close(); completions.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}`;
  const gpx = '<gpx><trk><trkseg><trkpt lat="-37.8" lon="144.9"><time>2020-01-01T08:00:00Z</time></trkpt><trkpt lat="-37.9" lon="145"><time>2020-01-01T09:00:00Z</time></trkpt></trkseg></trk></gpx>';
  assert.equal((await fetch(endpoint + '/track', { method: 'POST', headers: { 'content-type': 'application/gpx+xml' }, body: gpx })).status, 201);
  const post = (action: string) => fetch(endpoint + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const { startedAt } = await (await post('/start')).json() as { startedAt: string }, done = await post('/complete');
  assert.equal(done.status, 200);
  assert.ok((await done.json() as { outcome: { actualEndedAt: string } }).outcome.actualEndedAt >= startedAt);
});
