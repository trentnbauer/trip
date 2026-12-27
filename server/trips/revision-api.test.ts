import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-revision-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Example weekend',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const day = store.createDay(trip.id, { dayNumber: 1, notes: 'Day notes' });
  const stop = store.createStop({
    name: 'Example lookout', category: 'scenic_lookout',
    location: { label: 'Example ridge', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 25, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return {
    base: `http://127.0.0.1:${address.port}`,
    tripId: trip.id,
  };
}

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates, lists and retrieves trip revision snapshots', async t => {
  const { base, tripId } = await startApi(t);
  const collection = `${base}/api/trips/${tripId}/revisions`;
  assert.deepEqual((await (await fetch(collection)).json() as { revisions: Array<{ revisionNumber: number }> }).revisions.map(item => item.revisionNumber), [2, 1]);

  const created = await fetch(collection, json({ reason: 'Before route changes' }));
  assert.equal(created.status, 201);
  const location = created.headers.get('location') ?? '';
  assert.match(location, /\/revisions\//);
  const { revision } = await created.json() as { revision: { id: string; revisionNumber: number; snapshot: { trip: { id: string }; days: Array<{ day: { dayNumber: number }; stops: Array<{ stop: { name: string } }> }> } } };
  assert.equal(revision.revisionNumber, 3);
  assert.equal(revision.snapshot.trip.id, tripId);
  assert.equal(revision.snapshot.days[0].day.dayNumber, 1);
  assert.equal(revision.snapshot.days[0].stops[0].stop.name, 'Example lookout');

  const list = await fetch(collection);
  const revisions = (await list.json() as { revisions: Array<{ id: string; revisionNumber: number }> }).revisions;
  assert.deepEqual(revisions.map(item => item.revisionNumber), [3, 2, 1]);
  assert.equal('snapshot' in revisions[0], false);

  const retrieved = await fetch(`${base}${location}`);
  assert.equal(retrieved.status, 200);
  assert.equal((await retrieved.json() as { revision: { id: string } }).revision.id, revision.id);
});

test('increments revision numbers and validates create requests', async t => {
  const { base, tripId } = await startApi(t);
  const collection = `${base}/api/trips/${tripId}/revisions`;
  const first = await fetch(collection, json({}));
  const second = await fetch(collection, json({ reason: 'Second snapshot' }));
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal((await second.json() as { revision: { revisionNumber: number } }).revision.revisionNumber, 4);

  assert.equal((await fetch(collection, json({ reason: '  ' }))).status, 400);
  assert.equal((await fetch(collection, json({ reason: 'x'.repeat(201) }))).status, 400);
  assert.equal((await fetch(collection, json({ snapshot: {} }))).status, 400);
});

test('returns not found for missing trips and revisions and restricts methods', async t => {
  const { base, tripId } = await startApi(t);
  assert.equal((await fetch(`${base}/api/trips/missing/revisions`)).status, 404);
  assert.equal((await fetch(`${base}/api/trips/${tripId}/revisions/missing`)).status, 404);
  const collection = `${base}/api/trips/${tripId}/revisions`;
  const method = await fetch(collection, { method: 'DELETE' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET, POST');
});

test('restores a revision over HTTP and saves the trip as it was first', async t => {
  const { base, tripId } = await startApi(t);
  const collection = `${base}/api/trips/${tripId}/revisions`;
  const { revision } = await (await fetch(collection, json({}))).json() as { revision: { id: string; revisionNumber: number } };
  assert.equal((await fetch(`${base}/api/trips/${tripId}`, json({ name: 'Renamed' }, 'PATCH'))).status, 200);

  const restored = await fetch(`${collection}/${revision.id}/restore`, { method: 'POST' });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json() as { trip: { name: string } }).trip.name, 'Example weekend');
  const { revisions } = await (await fetch(collection)).json() as { revisions: Array<{ id: string; reason?: string }> };
  assert.equal(revisions[0].reason, `Before restoring version ${revision.revisionNumber}`);
  const undo = await fetch(`${collection}/${revisions[0].id}/restore`, { method: 'POST' });
  assert.equal((await undo.json() as { trip: { name: string } }).trip.name, 'Renamed');

  assert.equal((await fetch(`${collection}/missing/restore`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${collection}/${revision.id}/restore`)).status, 405);
});

test('lists removed stops and puts one back', async t => {
  const { base, tripId } = await startApi(t), trip = `${base}/api/trips/${tripId}`, list = `${trip}/removed-stops`;
  const read = async (url: string) => (await fetch(url)).json() as Promise<any>;
  assert.deepEqual(await read(list), { removedStops: [] });
  const { days: [day] } = await read(trip + '/days'), stops = `${trip}/days/${day.id}/stops`, [{ stop }] = (await read(stops)).stops;
  await fetch(`${stops}/${stop.id}`, { method: 'DELETE' });
  const { removedStops } = await read(list);
  assert.deepEqual([removedStops.length, removedStops[0].stop, removedStops[0].dayNumber], [1, stop, 1]);
  assert.equal((await fetch(`${list}/missing`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(list, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${list}/${stop.id}`, { method: 'POST' })).status, 201);
  assert.deepEqual((await read(stops)).stops.map((x: any) => x.stop), [stop]);
  assert.deepEqual(await read(list), { removedStops: [] });
  assert.equal((await fetch(`${list}/${stop.id}`, { method: 'POST' })).status, 404, 'it is on the trip already');
  await fetch(`${stops}/${stop.id}`, { method: 'DELETE' });
  await fetch(`${trip}/days/${day.id}`, { method: 'DELETE' });
  assert.equal((await fetch(`${list}/${stop.id}`, { method: 'POST' })).status, 409, 'no day to put it on');
});

test('undoes and redoes the last change', async t => {
  const { base, tripId } = await startApi(t), trip = `${base}/api/trips/${tripId}`;
  const name = async () => ((await (await fetch(trip)).json()) as any).trip.name;
  await fetch(trip, json({ name: 'Renamed' }, 'PATCH'));
  assert.equal((await fetch(`${trip}/revisions/redo`, json({}))).status, 409);
  for (const bad of [{ withinSeconds: -1 }, { withinSeconds: '5' }, { other: 1 }, []]) assert.equal((await fetch(`${trip}/revisions/undo`, json(bad))).status, 400);
  assert.equal((await fetch(`${trip}/revisions/undo`)).status, 405);
  assert.equal((await fetch(`${trip}/revisions/undo`, json({ withinSeconds: 60 }))).status, 200);
  assert.equal(await name(), 'Example weekend');
  assert.equal((await fetch(`${trip}/revisions/redo`, json({}))).status, 200);
  assert.equal(await name(), 'Renamed');
});
