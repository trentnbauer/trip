import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { Auth } from '../auth.ts';
import type { AiItineraryRequest } from '../providers/contracts.ts';
import type { Place } from './model.ts';
import { openTripStore, type TripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import { visitedElsewhere } from './visited.ts';

const at = (label: string, latitude: number, longitude: number, providerPlaceId?: string) => ({ label, latitude, longitude, ...(providerPlaceId ? { providerPlaceId } : {}) });
function open(t: { after(fn: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-visited-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return store;
}
function addTrip(store: TripStore, name: string, stops: Array<{ name: string; location: ReturnType<typeof at>; placeId?: string; visited?: boolean }> = [], requiredStops: string[] = []) {
  const parsed = parseTripCreate({ name, startLocation: at('Start', -37.8, 144.9), preferences: { interests: ['scenic'], exclusions: [], requiredStops, dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300 } });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const trip = store.create(parsed.value), day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  for (const [i, { visited, ...stop }] of stops.entries()) {
    const { id } = store.createStop({ ...stop, category: 'attraction', durationMinutes: 30, origin: 'manual' });
    store.addStopToDay(day.id, id, i + 1);
    if (visited) store.setStopVisited(day.id, id, true);
  }
  return { id: trip.id, stopsPath: `/api/trips/${trip.id}/days/${day.id}/stops` };
}
async function serve(t: { after(fn: () => Promise<void>): void }, options: Parameters<typeof createHandler>[0]) {
  const server = createServer(createHandler(options));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

test('a place counts as visited elsewhere by its provider record, or by its name nearby', t => {
  const store = open(t);
  const past = addTrip(store, 'Trip A', [
    { name: 'Old Lighthouse', location: at('Old Lighthouse', -38.46, 144.1, 'node:1'), placeId: 'overpass:node:1', visited: true },
    { name: 'Pier', location: at('Pier', -38.5, 144), visited: true },
    { name: 'Skipped Falls', location: at('Skipped Falls', -38.6, 143.9) },
  ]);
  const next = addTrip(store, 'Trip B'), look = visitedElsewhere(store, next.id);
  assert.equal(look({ placeId: 'overpass:node:1', name: 'Renamed', location: at('x', -38.46, 144.1) })?.tripName, 'Trip A');
  assert.equal(look({ name: ' pier ', location: at('x', -38.501, 144) })?.tripId, past.id);
  assert.equal(look({ name: 'Pier', location: at('x', -38.6, 144) }), undefined, 'another pier 11 km away');
  assert.equal(look({ name: 'Skipped Falls', location: at('x', -38.6, 143.9) }), undefined, 'planned but never visited');
  assert.equal(visitedElsewhere(store, past.id)({ name: 'Pier', location: at('x', -38.5, 144) }), undefined, 'its own trip does not count');
});

test('the list of visits kept in memory follows changes made here and through another connection', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-visits-')), path = join(dir, 'trips.sqlite'), store = openTripStore(path), other = openTripStore(path);
  t.after(() => { store.close(); other.close(); rmSync(dir, { recursive: true, force: true }); });
  const names = () => store.listVisitedStops().map(visit => visit.tripName);
  const { id } = addTrip(store, 'Trip A', [{ name: 'Pier', location: at('Pier', -38.5, 144), visited: true }]);
  assert.deepEqual(names(), ['Trip A']);
  assert.equal(store.listVisitedStops(), store.listVisitedStops(), 'not read again when nothing was saved');
  store.update({ ...store.get(id)!, name: 'Renamed' });
  assert.deepEqual(names(), ['Renamed']);
  other.delete(id);
  assert.deepEqual(names(), []);
});

test('a trip’s stops say where they were visited before, only from trips the person can open', async t => {
  const store = open(t), pier = { name: 'Pier', location: at('Pier', -38.5, 144) };
  const person = (name: string, role: 'admin' | 'member') => {
    const user = store.createUser({ name, role }), token = name + '-session';
    store.createSession(createHash('sha256').update(token).digest('hex'), user.id, new Date(Date.now() + 864e5).toISOString());
    return { id: user.id, cookie: 'trip_session=' + token };
  };
  const ada = person('ada', 'admin'), bob = person('bob', 'member');
  const past = addTrip(store, 'Bob’s secret trip', [{ ...pier, visited: true }]), adas = addTrip(store, 'Ada trip', [pier]), bobs = addTrip(store, 'Bob trip', [pier]);
  store.setTripOwner(past.id, bob.id); store.setTripOwner(adas.id, ada.id); store.setTripOwner(bobs.id, bob.id);
  const origin = await serve(t, { tripStore: store, auth: new Auth({ store }) });
  const stops = async (path: string, cookie: string) => (await (await fetch(origin + path, { headers: { cookie } })).json() as { stops: Array<{ visitedBefore?: { tripName: string; visitedAt: string } }> }).stops;
  assert.equal((await stops(bobs.stopsPath, bob.cookie))[0].visitedBefore?.tripName, 'Bob’s secret trip');
  assert.equal((await stops(adas.stopsPath, ada.cookie))[0].visitedBefore, undefined, 'an admin’s own trip is not marked with someone else’s visits');
  store.setTripShares(past.id, [{ userId: ada.id, access: 'view' }]);
  assert.equal((await stops(adas.stopsPath, ada.cookie))[0].visitedBefore?.tripName, 'Bob’s secret trip', 'until it is shared');
  const added = await fetch(origin + adas.stopsPath, { method: 'POST', headers: { cookie: ada.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ...pier, category: 'beach', durationMinutes: 30 }) });
  const { stop, visitedBefore } = await added.json() as { stop: { id: string }; visitedBefore?: { tripName: string } };
  assert.equal(visitedBefore?.tripName, 'Bob’s secret trip', 'a stop says so as it is added');
  const moved = await fetch(`${origin}${adas.stopsPath}/${stop.id}`, { method: 'PATCH', headers: { cookie: ada.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hill', location: at('Hill', -37, 145) }) });
  assert.deepEqual([moved.status, (await moved.json() as { visitedBefore?: object }).visitedBefore], [200, undefined], 'and stops saying so once it is somewhere else');
});

test('AI ideas get places visited on another trip last and marked, unless the trip needs them', async t => {
  const store = open(t);
  const place = (id: string, name: string): Place => ({ id, name, category: 'scenic_lookout', location: at(name, -37.81, 144.91, id), source: { provider: 'test', providerPlaceId: id } });
  addTrip(store, 'Trip A', ['Seen', 'Seen but wanted'].map((name, i) => ({ name, location: at(name, -37.81, 144.91, 'p' + (i + 1)), placeId: 'p' + (i + 1), visited: true })));
  const trip = addTrip(store, 'Trip B', [], ['Seen but wanted']);
  let asked: AiItineraryRequest | undefined;
  const metadata = { provider: 'test', retrievedAt: new Date().toISOString() };
  const origin = await serve(t, { tripStore: store, providers: {
    places: { search: async ({ query }) => ({ data: [place('p1', 'Seen'), place('p2', 'Seen but wanted'), place('p3', 'New')].filter(p => !query || p.name === query), metadata }) },
    itinerary: { suggest: async input => { asked = input; return { data: { days: [{ dayNumber: 1, placeIds: ['p2', 'p1'] }], warnings: [] }, metadata }; } },
  } });
  const response = await fetch(`${origin}/api/trips/${trip.id}/suggest-itinerary`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.deepEqual(asked!.candidates.map(c => [c.placeId, c.visitedBefore]), [['p3', undefined], ['p2', undefined], ['p1', true]]);
  assert.equal(JSON.stringify(asked).includes('Trip A'), false, 'the AI service is not told which trip');
  const draft = await response.json() as { visitedBefore: Record<string, { tripName: string }> };
  assert.deepEqual(Object.keys(draft.visitedBefore).sort(), ['p1', 'p2'], 'the draft shows both');
  assert.equal(draft.visitedBefore.p1.tripName, 'Trip A');
  await fetch(`${origin}/api/trips/${trip.id}/suggest-itinerary?candidateLimit=1`, { method: 'POST' });
  assert.deepEqual(asked!.candidates.map(c => c.placeId), ['p3', 'p2'], 'and are the first to go from a full list');
});
