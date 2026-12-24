import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { refreshDayRouteLegs, straightLineMetres, STRAIGHT_LINE } from './route-refresh.ts';
import { UnsupportedProviderCapabilityError, type RoutingProvider } from '../providers/contracts.ts';

function setup(endLocation?: { label: string; latitude: number; longitude: number }) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-route-refresh-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const trip = store.create({ name: 'Loop', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, ...(endLocation ? { endLocation } : {}),
    preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } } });
  const day1 = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const day2 = store.createDay(trip.id, { dayNumber: 2, notes: '' });
  const stop = (name: string, latitude: number, longitude: number) => store.createStop({ name, category: 'attraction', location: { label: name, latitude, longitude }, durationMinutes: 30, origin: 'manual' });
  return { store, trip, day1, day2, stop, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('straight-line distance is about right', () => {
  const metres = straightLineMetres({ label: 'a', latitude: -37.8136, longitude: 144.9631 }, { label: 'b', latitude: -33.8688, longitude: 151.2093 });
  assert.ok(Math.abs(metres - 714_000) < 5_000, String(metres));
});

test('without a routing service, legs run start → stops, days chain on, and a loop returns home', async () => {
  const { store, trip, day1, day2, stop, done } = setup();
  try {
    const a = stop('A', -37.7, 144.8), b = stop('B', -37.6, 144.7), c = stop('C', -37.5, 144.6);
    store.addStopToDay(day1.id, a.id, 1); store.addStopToDay(day1.id, b.id, 2); store.addStopToDay(day2.id, c.id, 1);
    const revisions = store.listRevisions(trip.id).length;
    const first = await refreshDayRouteLegs(store, trip.id, day1.id);
    assert.deepEqual(first.routeLegs.map(l => [l.fromStopId ?? 'start', l.toStopId ?? 'end']), [['start', a.id], [a.id, b.id]]);
    assert.ok(first.routeLegs.every(l => l.provider === STRAIGHT_LINE && l.distanceMetres > 0 && l.durationSeconds > 0));
    const second = await refreshDayRouteLegs(store, trip.id, day2.id);
    assert.deepEqual(second.routeLegs.map(l => [l.fromLocation.label, l.toLocation.label]), [['B', 'C'], ['C', 'Home']]);
    assert.equal(store.listRevisions(trip.id).length, revisions, 'no extra revision for a recalculation');
    store.removeStopFromDay(day2.id, c.id);
    assert.deepEqual((await refreshDayRouteLegs(store, trip.id, day2.id)).routeLegs.map(l => [l.fromLocation.label, l.toLocation.label]), [['B', 'Home']], 'a loop still drives home on an empty last day');
  } finally { done(); }
});

test('an empty last day keeps the drive to the destination', async () => {
  const { store, trip, day1, day2, stop, done } = setup({ label: 'Apollo Bay', latitude: -38.75, longitude: 143.67 });
  try {
    const pier = stop('Lorne Pier', -38.54, 143.97);
    store.addStopToDay(day1.id, pier.id, 1);
    const routes = async () => [...(await refreshDayRouteLegs(store, trip.id, day1.id)).routeLegs, ...(await refreshDayRouteLegs(store, trip.id, day2.id)).routeLegs].map(l => [l.fromLocation.label, l.toLocation.label]);
    assert.deepEqual(await routes(), [['Home', 'Lorne Pier'], ['Lorne Pier', 'Apollo Bay']]);
    const day3 = store.createDay(trip.id, { dayNumber: 3, notes: '' });
    assert.deepEqual(await routes(), [['Home', 'Lorne Pier']], 'an empty day in the middle has nowhere to go');
    assert.deepEqual((await refreshDayRouteLegs(store, trip.id, day3.id)).routeLegs.map(l => [l.fromLocation.label, l.toLocation.label]), [['Lorne Pier', 'Apollo Bay']]);
    const copy = store.duplicateTrip(trip.id)!;
    assert.deepEqual(store.listDays(copy.id).map(d => store.listRouteLegs(d.id).length), [1, 0, 1], 'a copy keeps it');
  } finally { done(); }
});

test('the routing service is used, and a failing leg falls back to a straight line', async () => {
  const { store, trip, day1, stop, done } = setup({ label: 'Lorne', latitude: -38.54, longitude: 143.97 });
  try {
    const a = stop('A', -37.7, 144.8), b = stop('B', -37.6, 144.7);
    store.addStopToDay(day1.id, a.id, 1); store.addStopToDay(day1.id, b.id, 2);
    let calls = 0;
    const routing: RoutingProvider = { async route(from, to) {
      if (++calls === 2) throw new Error('down');
      return { data: { distanceMetres: 1000, durationSeconds: 120, provider: 'osrm', calculatedAt: new Date().toISOString(), geometry: 'abc' }, metadata: { provider: 'osrm', retrievedAt: new Date().toISOString() } } as never;
    } };
    const { routeLegs, fallback } = await refreshDayRouteLegs(store, trip.id, day1.id, routing);
    assert.deepEqual(routeLegs.map(l => l.provider), ['osrm', STRAIGHT_LINE], 'day 1 of 2 does not go to the destination');
    assert.equal(fallback, 1);
    assert.equal(routeLegs[0].geometry, 'abc');
  } finally { done(); }
});

test('POST …/route-legs/refresh recalculates over HTTP', async () => {
  const { createServer } = await import('node:http');
  const { createHandler } = await import('../app.ts');
  const { store, trip, day1, stop, done } = setup();
  const server = createServer(createHandler({ tripStore: store, providers: {} })).listen(0);
  try {
    await new Promise(r => server.once('listening', r));
    const a = stop('A', -37.7, 144.8); store.addStopToDay(day1.id, a.id, 1);
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}/days/${day1.id}/route-legs/refresh`;
    const res = await fetch(url, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).routeLegs.length, 1);
    assert.equal((await fetch(url)).status, 405);
  } finally { server.close(); done(); }
});

test('a routing server that cannot promise toll or surface rules still draws the road route', async () => {
  const { store, trip, day1, stop, done } = setup();
  try {
    store.addStopToDay(day1.id, stop('A', -37.7, 144.8).id, 1);
    const asked: unknown[] = [];
    const routing: RoutingProvider = {
      async route(from, _to, options) {
        asked.push(options);
        if (options.avoidTolls || options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('cannot guarantee');
        const calculatedAt = new Date().toISOString();
        return { data: { fromLocation: from, toLocation: _to, distanceMetres: 15000, durationSeconds: 900, provider: 'osrm', calculatedAt }, metadata: { provider: 'osrm', retrievedAt: calculatedAt } } as any;
      },
    };
    const result = await refreshDayRouteLegs(store, trip.id, day1.id, routing);
    assert.equal(result.routeLegs[0].provider, 'osrm');
    assert.equal(result.fallback, 0);
    assert.deepEqual(asked, [{ avoidTolls: true, roadSurface: 'any' }, { avoidTolls: false, roadSurface: 'any' }]);
  } finally { done(); }
});

test('tolls stay avoided when only the road-surface preference is refused, and can be allowed', async () => {
  const { store, trip, day1, stop, done } = setup();
  try {
    store.update({ ...trip, preferences: { ...trip.preferences, roadSurface: 'sealed_preferred' } });
    store.addStopToDay(day1.id, stop('A', -37.7, 144.8).id, 1);
    const asked: unknown[] = [];
    const routing: RoutingProvider = {
      async route(from, to, options) {
        asked.push(options);
        if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('cannot guarantee');
        const calculatedAt = new Date().toISOString();
        return { data: { fromLocation: from, toLocation: to, distanceMetres: 15000, durationSeconds: 900, provider: 'osrm', calculatedAt }, metadata: { provider: 'osrm', retrievedAt: calculatedAt } } as any;
      },
    };
    await refreshDayRouteLegs(store, trip.id, day1.id, routing);
    assert.deepEqual(asked, [{ avoidTolls: true, roadSurface: 'sealed_preferred' }, { avoidTolls: true, roadSurface: 'any' }], 'tolls are still avoided');
    asked.length = 0;
    await refreshDayRouteLegs(store, trip.id, day1.id, routing, false);
    assert.deepEqual(asked, [{ avoidTolls: false, roadSurface: 'sealed_preferred' }, { avoidTolls: false, roadSurface: 'any' }]);
  } finally { done(); }
});

test('stops changed while the routing service answers are routed as they are now, and a removed day saves nothing', async () => {
  const { store, trip, day1, stop, done } = setup();
  try {
    const a = stop('A', -37.7, 144.8), b = stop('B', -37.6, 144.7);
    store.addStopToDay(day1.id, a.id, 1); store.addStopToDay(day1.id, b.id, 2);
    let meanwhile: (() => void) | undefined = () => { store.removeStopFromDay(day1.id, a.id); };
    const routing = { route: async () => {
      meanwhile?.(); meanwhile = undefined;
      const now = new Date().toISOString();
      return { data: { distanceMetres: 5, durationSeconds: 6, provider: 'test', calculatedAt: now }, metadata: { provider: 'test', retrievedAt: now } };
    } } as unknown as RoutingProvider;
    assert.deepEqual((await refreshDayRouteLegs(store, trip.id, day1.id, routing)).routeLegs.map(l => [l.fromLocation.label, l.toStopId]), [['Home', b.id]]);
    meanwhile = () => { store.deleteDay(trip.id, day1.id); };
    await assert.rejects(refreshDayRouteLegs(store, trip.id, day1.id, routing), /does not exist/);
  } finally { done(); }
});
