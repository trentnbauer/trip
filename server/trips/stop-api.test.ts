import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-stop-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Example weekend',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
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
    collection: `http://127.0.0.1:${address.port}/api/trips/${trip.id}/days/${day.id}/stops`,
    store, dayId: day.id,
  };
}

const stopInput = (name: string) => ({
  name,
  category: 'scenic_lookout',
  location: { label: 'Example ridge', latitude: -37.8, longitude: 144.9 },
  description: 'A viewpoint.',
  durationMinutes: 30,
  notes: 'Bring a camera.',
});

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates and lists manual stops attached to a trip day', async t => {
  const { collection } = await startApi(t);
  const created = await fetch(collection, json(stopInput('First lookout')));
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location') ?? '', /\/stops\//);
  const first = await created.json() as { association: { order: number }; stop: { id: string; origin: string } };
  assert.equal(first.association.order, 1);
  assert.equal(first.stop.origin, 'manual');

  const secondResponse = await fetch(collection, json(stopInput('Second lookout')));
  assert.equal(secondResponse.status, 201);
  const second = await secondResponse.json() as { association: { order: number }; stop: { id: string } };
  assert.equal(second.association.order, 2);

  const list = await fetch(collection);
  assert.equal(list.status, 200);
  const values = (await list.json() as { stops: Array<{ stop: { id: string } }> }).stops;
  assert.deepEqual(values.map(item => item.stop.id), [first.stop.id, second.stop.id]);
});

test('reorders stops and retrieves an individual stop association', async t => {
  const { collection } = await startApi(t);
  const first = await (await fetch(collection, json(stopInput('First')))).json() as { stop: { id: string } };
  const second = await (await fetch(collection, json(stopInput('Second')))).json() as { stop: { id: string } };

  const reordered = await fetch(collection, json({ orderedStopIds: [second.stop.id, first.stop.id] }, 'PATCH'));
  assert.equal(reordered.status, 200);
  const stops = (await reordered.json() as { stops: Array<{ association: { order: number }; stop: { id: string } }> }).stops;
  assert.deepEqual(stops.map(item => [item.stop.id, item.association.order]), [
    [second.stop.id, 1], [first.stop.id, 2],
  ]);

  const item = await fetch(`${collection}/${second.stop.id}`);
  assert.equal(item.status, 200);
  assert.equal((await item.json() as { stop: { id: string } }).stop.id, second.stop.id);
});

test('updates stop details but keeps the origin server-controlled', async t => {
  const { collection } = await startApi(t);
  const created = await fetch(collection, json(stopInput('Original name')));
  const { stop } = await created.json() as { stop: { id: string } };
  const response = await fetch(`${collection}/${stop.id}`, json({
    name: 'Updated name',
    notes: null,
    origin: 'generated',
  }, 'PATCH'));
  assert.equal(response.status, 400);

  const validUpdate = await fetch(`${collection}/${stop.id}`, json({
    name: 'Updated name',
    notes: null,
  }, 'PATCH'));
  assert.equal(validUpdate.status, 200);
  const updated = await validUpdate.json() as { stop: { name: string; notes?: string; origin: string } };
  assert.equal(updated.stop.name, 'Updated name');
  assert.equal(updated.stop.notes, undefined);
  assert.equal(updated.stop.origin, 'manual');
});

test('an AI stop someone edits becomes theirs, so redoing its day keeps it', async t => {
  const { collection, store, dayId } = await startApi(t);
  const stop = store.createStop({ name: 'From AI', category: 'attraction', location: { label: 'Here', latitude: -37.8, longitude: 144.9 }, durationMinutes: 30, origin: 'generated' });
  store.addStopToDay(dayId, stop.id, 1);
  const response = await fetch(`${collection}/${stop.id}`, json({ notes: 'Bring the tripod' }, 'PATCH'));
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { stop: { origin: string } }).stop.origin, 'manual');
});

test('reorders only when every associated stop appears exactly once', async t => {
  const { collection } = await startApi(t);
  const first = await (await fetch(collection, json(stopInput('First')))).json() as { stop: { id: string } };
  const second = await (await fetch(collection, json(stopInput('Second')))).json() as { stop: { id: string } };
  const invalid = await fetch(collection, json({ orderedStopIds: [first.stop.id, first.stop.id] }, 'PATCH'));
  assert.equal(invalid.status, 400);
  const valid = await fetch(collection, json({ orderedStopIds: [second.stop.id, first.stop.id] }, 'PATCH'));
  assert.equal(valid.status, 200);
});

test('removes a stop from a day without deleting unrelated itinerary entries', async t => {
  const { collection } = await startApi(t);
  const first = await (await fetch(collection, json(stopInput('First')))).json() as { stop: { id: string } };
  const second = await (await fetch(collection, json(stopInput('Second')))).json() as { stop: { id: string } };
  const removed = await fetch(`${collection}/${first.stop.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const remaining = (await (await fetch(collection)).json() as { stops: Array<{ stop: { id: string } }> }).stops;
  assert.deepEqual(remaining.map(item => item.stop.id), [second.stop.id]);
});

test('rejects invalid stop input and unsupported methods', async t => {
  const { collection } = await startApi(t);
  assert.equal((await fetch(collection, json({ ...stopInput('Bad'), origin: 'generated' }))).status, 400);
  assert.equal((await fetch(collection, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${collection}/missing`, { method: 'GET' })).status, 404);
});

test('marks a stop visited and allows clearing its visit state', async t => {
  const { collection } = await startApi(t);
  const created = await fetch(collection, json(stopInput('Visited lookout')));
  assert.equal(created.status, 201);
  const { stop } = await created.json() as { stop: { id: string } };
  const endpoint = collection + '/' + encodeURIComponent(stop.id) + '/visited';

  const visited = await fetch(endpoint, json({ visited: true }, 'PATCH'));
  assert.equal(visited.status, 200);
  const marked = await visited.json() as { association: { visitedAt?: string } };
  assert.ok(marked.association.visitedAt);
  assert.ok(!Number.isNaN(Date.parse(marked.association.visitedAt)));

  const unvisited = await fetch(endpoint, json({ visited: false }, 'PATCH'));
  assert.equal(unvisited.status, 200);
  const cleared = await unvisited.json() as { association: { visitedAt?: string } };
  assert.equal(cleared.association.visitedAt, undefined);

  const visitedAt = async (at: string) => (await (await fetch(endpoint, json({ visited: true, visitedAt: at }, 'PATCH'))).json() as { association: { visitedAt: string } }).association.visitedAt;
  assert.equal(await visitedAt('2026-12-01T09:30:00.000Z'), '2026-12-01T09:30:00.000Z', 'marked earlier, with no signal');
  await fetch(endpoint, json({ visited: false }, 'PATCH'));
  assert.ok(Date.parse(await visitedAt('2999-01-01T00:00:00Z')) <= Date.now(), 'never in the future');
  assert.equal((await fetch(endpoint, json({ visited: true, visitedAt: 'yesterday' }, 'PATCH'))).status, 400);

  const invalid = await fetch(endpoint, json({ visited: 'yes' }, 'PATCH'));
  assert.equal(invalid.status, 400);
  const wrongMethod = await fetch(endpoint, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'PATCH');
});

test('stops keep their place details, which are validated and can be cleared', async t => {
  const { collection } = await startApi(t);
  const details = {
    address: '1 Example Road, Lorne',
    website: 'https://example.org/lookout',
    openingHours: ['Mo-Su 09:00-17:00'],
    source: { provider: 'overpass', providerPlaceId: 'node/1', verifiedAt: '2026-12-21T00:00:00.000Z' },
    extra: 'dropped',
  };
  const response = await fetch(collection, json({ ...stopInput('With details'), details }));
  const created = await response.json() as { stop: { id: string; details: unknown } };
  assert.equal(response.status, 201, JSON.stringify(created));
  const { extra, ...kept } = details; void extra;
  assert.deepEqual(created.stop.details, kept);
  const listed = await (await fetch(collection)).json() as { stops: Array<{ stop: { details?: unknown } }> };
  assert.deepEqual(listed.stops[0].stop.details, kept);

  assert.equal((await fetch(collection, json({ ...stopInput('Bad link'), details: { ...details, website: 'javascript:alert(1)' } }))).status, 400);
  assert.equal((await fetch(collection, json({ ...stopInput('No source'), details: { address: 'x' } }))).status, 400);

  const item = `${collection}/${created.stop.id}`;
  const renamed = await (await fetch(item, json({ name: 'Renamed' }, 'PATCH'))).json() as { stop: { details?: unknown } };
  assert.deepEqual(renamed.stop.details, kept, 'other edits keep the details');
  const cleared = await (await fetch(item, json({ details: null }, 'PATCH'))).json() as { stop: { details?: unknown } };
  assert.equal(cleared.stop.details, undefined);
});

test('a stop has a time to be there by and a booking reference, which are validated and can be cleared', async t => {
  const { collection, store } = await startApi(t);
  type Saved = { stop: { id: string; name: string; mustArriveBy?: string; bookingReference?: string } };
  const booking = ({ stop }: Saved) => [stop.mustArriveBy, stop.bookingReference];
  const response = await fetch(collection, json({ ...stopInput('Dinner'), mustArriveBy: '19:00', bookingReference: ' Table 4 ' }));
  const created = await response.json() as Saved;
  assert.equal(response.status, 201, JSON.stringify(created));
  assert.deepEqual(booking(created), ['19:00', 'Table 4']);
  const item = `${collection}/${created.stop.id}`;
  const patch = async (body: unknown) => { const r = await fetch(item, json(body, 'PATCH')); return { status: r.status, body: await r.json() as Saved }; };
  assert.deepEqual(booking((await patch({ name: 'Late dinner' })).body), ['19:00', 'Table 4'], 'other edits keep them');
  for (const bad of [{ mustArriveBy: '24:00' }, { mustArriveBy: '7pm' }, { mustArriveBy: 1140 }, { bookingReference: ' ' }, { bookingReference: 'x'.repeat(101) }, { bookingReference: 4 }])
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));

  const tripId = store.list()[0].id, copy = store.duplicateTrip(tripId)!;
  const copied = store.listDayStops(store.listDays(copy.id)[0].id)[0];
  assert.deepEqual(booking(copied), ['19:00', undefined], 'a copy of the trip keeps the time, not the booking');

  assert.deepEqual(booking((await patch({ mustArriveBy: null, bookingReference: null })).body), [undefined, undefined]);
  assert.deepEqual(booking((await (await fetch(item)).json()) as Saved), [undefined, undefined]);
  const before = store.listRevisions(tripId).map(r => store.getRevision(tripId, r.id)!).find(r => r.snapshot.days[0]?.stops[0]?.stop.name === 'Late dinner')!;
  store.restoreRevision(tripId, before.id);
  assert.deepEqual(booking((await (await fetch(item)).json()) as Saved), ['19:00', 'Table 4'], 'an old version brings them back');
});

test('a stop moves to the end of another day of the same trip, keeping its visit', async t => {
  const { base, collection, store, dayId } = await startApi(t);
  const tripId = store.list()[0].id, second = store.createDay(tripId, { dayNumber: 2, notes: '' });
  const other = store.createDay(store.duplicateTrip(tripId)!.id, { dayNumber: 9, notes: '' });
  const add = async (url: string, name: string) => (await (await fetch(url, json(stopInput(name)))).json() as { stop: { id: string } }).stop.id;
  const target = `${base}/api/trips/${tripId}/days/${second.id}/stops`;
  const there = await add(target, 'Already there'), moving = await add(collection, 'Moving'), staying = await add(collection, 'Staying');
  await fetch(`${collection}/${moving}/visited`, json({ visited: true }, 'PATCH'));

  for (const day of [other.id, 'nowhere', 5, null]) assert.equal((await fetch(`${collection}/${moving}`, json({ dayId: day }, 'PATCH'))).status, 400, String(day));
  assert.equal((await fetch(`${collection}/${moving}`, json({ dayId: second.id, name: '' }, 'PATCH'))).status, 400, 'a bad edit moves nothing');
  assert.equal(store.listDayStops(dayId).length, 2);

  const moved = await fetch(`${collection}/${moving}`, json({ dayId: second.id, name: 'Moved' }, 'PATCH'));
  assert.equal(moved.status, 200);
  const body = await moved.json() as { association: { tripDayId: string; order: number; visitedAt?: string }; stop: { name: string } };
  assert.deepEqual([body.stop.name, body.association.tripDayId, body.association.order], ['Moved', second.id, 2]);
  assert.ok(body.association.visitedAt);
  assert.deepEqual(store.listDayStops(dayId).map(x => x.stop.id), [staying]);
  assert.deepEqual(store.listDayStops(second.id).map(x => x.stop.id), [there, moving]);
  assert.equal((await fetch(`${target}/${moving}`, json({ dayId: second.id }, 'PATCH'))).status, 200, 'its own day is no move');
  store.addStopToDay(dayId, there, 9);
  assert.equal((await fetch(`${target}/${there}`, json({ dayId }, 'PATCH'))).status, 409, 'a stop is on a day once');
});

test('reorders several days at once, moving stops between them, all or nothing', async t => {
  const { base, collection, store, dayId } = await startApi(t);
  const tripId = store.list()[0].id, second = store.createDay(tripId, { dayNumber: 2, notes: '' }).id, path = `${base}/api/trips/${tripId}/stops`;
  const add = async (day: string, name: string) => (await (await fetch(collection.replace(dayId, day), json(stopInput(name)))).json() as { stop: { id: string } }).stop.id;
  const a = await add(dayId, 'A'), b = await add(dayId, 'B'), c = await add(second, 'C'), d = await add(second, 'D');
  store.setStopVisited(dayId, a, true);
  const names = () => [dayId, second].map(day => store.listDayStops(day).map(item => item.stop.name + item.association.order));
  const revisions = store.listRevisions(tripId).length;
  const response = await fetch(path, json({ days: [{ dayId, orderedStopIds: [d, a] }, { dayId: second, orderedStopIds: [b, c] }] }, 'PATCH'));
  assert.equal(response.status, 200);
  assert.deepEqual(names(), [['D1', 'A2'], ['B1', 'C2']]);
  assert.ok(store.listDayStops(dayId)[1].association.visitedAt, 'still visited');
  assert.equal(store.listRevisions(tripId).length, revisions + 1, 'one step to go back');
  for (const days of [[], [{ dayId, orderedStopIds: [d] }], [{ dayId, orderedStopIds: [d, a, a] }], [{ dayId, orderedStopIds: [d, c] }], [{ dayId: 'other', orderedStopIds: [] }],
    [{ dayId, orderedStopIds: [d, a] }, { dayId, orderedStopIds: [] }], [null], 'x']) assert.equal((await fetch(path, json({ days }, 'PATCH'))).status, 400, JSON.stringify(days));
  assert.equal((await fetch(path, json([], 'PATCH'))).status, 400);
  assert.equal((await fetch(path)).status, 405);
  assert.equal((await fetch(`${base}/api/trips/nope/stops`, json({ days: [] }, 'PATCH'))).status, 404);
  assert.deepEqual(names(), [['D1', 'A2'], ['B1', 'C2']]);
});

test('a change saved while another one is still arriving is kept', async t => {
  const { base, collection, store, dayId } = await startApi(t), trip = store.list()[0];
  const headers = { 'content-type': 'application/json' };
  const { stop } = await (await fetch(collection, { method: 'POST', headers, body: JSON.stringify(stopInput('Lookout')) })).json() as { stop: { id: string } };
  const patch = (url: string, body: unknown) => fetch(url, { method: 'PATCH', headers, body: JSON.stringify(body) });
  /** Sends the start of the body, lets another change through, then sends the rest. */
  const slowly = (url: string, body: unknown, meanwhile: () => Promise<unknown>) => new Promise<number>((resolve, reject) => {
    const text = JSON.stringify(body), req = request(url, { method: 'PATCH', headers: { ...headers, 'content-length': Buffer.byteLength(text) } }, res => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject); req.write(text[0]);
    setTimeout(() => { meanwhile().then(() => req.end(text.slice(1)), reject); }, 50);
  });
  const tripUrl = base + '/api/trips/' + trip.id, dayUrl = tripUrl + '/days/' + dayId, stopUrl = collection + '/' + stop.id;
  assert.equal(await slowly(stopUrl, { name: 'Renamed' }, () => patch(stopUrl, { durationMinutes: 95 })), 200);
  assert.equal(await slowly(dayUrl, { startTime: '08:00' }, () => patch(dayUrl, { notes: 'Pack lunch' })), 200);
  assert.equal(await slowly(tripUrl, { name: 'New name' }, () => patch(tripUrl, { preferences: { dailyDrivingMaxMinutes: 400 } })), 200);
  const saved = store.getStop(stop.id)!, day = store.getDay(trip.id, dayId)!, now = store.get(trip.id)!;
  assert.deepEqual([saved.name, saved.durationMinutes], ['Renamed', 95]);
  assert.deepEqual([day.startTime, day.notes], ['08:00', 'Pack lunch']);
  assert.deepEqual([now.name, now.preferences.dailyDrivingMaxMinutes], ['New name', 400]);
});
