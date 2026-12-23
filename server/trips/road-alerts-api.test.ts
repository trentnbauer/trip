import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { area, closure, fire, warning } from '../providers/victoria-alerts.samples.ts';
import { VictoriaAlerts } from '../providers/victoria-alerts.ts';
import type { Trip, TripDay } from './model.ts';
import { daysAhead, shapeMetres } from './road-alerts-api.ts';
import { openTripStore } from './store.ts';
import { openTripCompletionStore } from './completion-store.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/** Encoded polyline of [latitude, longitude] points, as a routing server sends. */
function encode(points: Array<[number, number]>): string {
  let out = '', before = [0, 0];
  for (const p of points) for (const i of [0, 1]) {
    const now = Math.round(p[i] * 1e5); let v = now - before[i]; before[i] = now; v = v < 0 ? ~(v << 1) : v << 1;
    for (; v >= 0x20; v >>= 5) out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    out += String.fromCharCode(v + 63);
  }
  return out;
}
const place = (label: string, latitude: number, longitude: number) => ({ label, latitude, longitude });
const ballarat = place('Ballarat', -37.5622, 143.8503), colac = place('Colac', -38.3394, 143.5868), albury = place('Albury', -36.0737, 146.9135), goulburn = place('Goulburn', -34.7546, 149.7186);
const today = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Australia/Melbourne' });

async function ask(options: { feeds?: () => Response; closures?: () => Response; key?: boolean; off?: boolean; from?: typeof ballarat; to?: typeof ballarat; road?: Array<[number, number]>; date?: string | null; start?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-alerts-')), file = join(dir, 'trips.sqlite'), store = openTripStore(file), completionStore = openTripCompletionStore(file);
  let asked = 0;
  const fetchImpl = (async (url: string) => { asked++; return String(url).includes('osom') ? (options.feeds ?? (() => json({ features: [warning(), fire()] })))() : (options.closures ?? (() => json({ meta: { total_pages: 1 }, data: { features: [closure()] } })))(); }) as typeof fetch;
  const server = createServer(createHandler({ tripStore: store, completionStore, providers: options.off ? {} : { alerts: new VictoriaAlerts({ fetchImpl, ...(options.key === false ? {} : { roadsKey: 'k' }) }) } })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trips`;
  const warn = console.warn; console.warn = () => {};
  try {
    const from = options.from ?? ballarat, to = options.to ?? colac;
    const { trip } = await (await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Drive', startLocation: from, preferences: {} }) })).json() as { trip: Trip };
    const day = store.createDay(trip.id, { dayNumber: 1, notes: '', ...(options.date === null ? {} : { date: options.date ?? today() }) } as Omit<TripDay, 'id' | 'tripId'>);
    const stop = store.createStop({ name: to.label, category: 'attraction', location: to, durationMinutes: 30, notes: '', origin: 'manual' } as Parameters<typeof store.createStop>[0]);
    store.addStopToDay(day.id, stop.id, 1);
    store.replaceRouteLegs(day.id, [{ order: 1, toStopId: stop.id, fromLocation: from, toLocation: to, distanceMetres: 90_000, durationSeconds: 4000, provider: 'test', calculatedAt: new Date().toISOString(), ...(options.road ? { geometry: encode(options.road) } : {}) }]);
    if (options.start) completionStore.start(trip.id, new Date().toISOString());
    const response = await fetch(`${base}/${trip.id}/road-alerts`);
    return { status: response.status, body: await response.json() as any, asked };
  } finally { console.warn = warn; server.close(); completionStore.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
}
const throughFire: Array<[number, number]> = [[-37.5622, 143.8503], [-37.7, 143.79], [-37.74, 143.79], [-37.77, 143.785], [-37.95, 143.74], [-38.3394, 143.5868]];
const west: Array<[number, number]> = [[-37.5622, 143.8503], [-37.6, 143.4], [-38.2, 143.4], [-38.3394, 143.5868]];

test('warns about the closed road, the warning area and the fire a route meets, the most serious first', async () => {
  const { status, body } = await ask({ road: throughFire });
  assert.equal(status, 200);
  const [day] = body.days;
  assert.equal(day.inVictoria, 'all');
  assert.equal(day.unmapped, false);
  assert.deepEqual(day.alerts.map((a: any) => a.kind), ['closed', 'watch', 'fire']);
  assert.equal(day.alerts[1].metres, 0);
  assert.ok(day.alerts[2].metres > 100 && day.alerts[2].metres < 1000);
  assert.ok(!('shapes' in day.alerts[0]));
  assert.equal(body.emergency.ok, true);
  assert.equal(body.roads.ok, true);
});

test('a route that keeps away has no warnings, but says when it was checked', async () => {
  const { body } = await ask({ road: west });
  assert.deepEqual(body.days[0].alerts, []);
  assert.ok(Date.parse(body.emergency.checkedAt));
});

test('a failed feed, a missing key and a drive with no road are each reported, never passed over', async () => {
  const failed = await ask({ road: west, feeds: () => json({}, 503), key: false });
  assert.equal(failed.body.emergency.ok, false);
  assert.equal(failed.body.roads, undefined);
  const refused = await ask({ road: west, closures: () => json({}, 401) });
  assert.equal(refused.body.roads.ok, false);
  assert.equal((await ask({})).body.days[0].unmapped, true);
});

test('says how much of a day is in Victoria, and asks nothing for a day that is not', async () => {
  assert.equal((await ask({ to: albury, road: [[-37.5622, 143.8503], [-36.36, 146.32], [-36.0737, 146.9135]] })).body.days[0].inVictoria, 'part');
  const nsw = await ask({ from: goulburn, to: place('Sydney', -33.8688, 151.2093) });
  assert.equal(nsw.body.days[0].inVictoria, 'none');
  assert.equal(nsw.asked, 0);
  // Its time zone is given as New South Wales, though it is on the Victorian side of the river.
  const swanHill = place('Swan Hill', -35.34, 143.55);
  assert.equal((await ask({ from: swanHill, to: swanHill })).body.days[0].inVictoria, 'part');
  const paris = place('Paris', 48.8566, 2.3522);
  assert.deepEqual((await ask({ from: paris, to: paris })).body, { days: [] });
});

test('a warning for the whole state reaches every day in it', async () => {
  const { body } = await ask({ road: west, feeds: () => json({ features: [warning({ statewide: 'Y' })] }) });
  assert.equal(body.days[0].alerts.length, 1);
  assert.equal(body.days[0].alerts[0].metres, undefined);
});

test('only days about to be driven are checked', async () => {
  assert.equal((await ask({ date: today(1) })).body.days.length, 1);
  assert.equal((await ask({ date: today(3) })).body.days.length, 0);
  assert.equal((await ask({ date: null })).body.days.length, 0);
  assert.equal((await ask({ date: null, start: true })).body.days.length, 1);
  assert.equal((await ask({ date: today(-1) })).body.days.length, 0);
  assert.equal((await ask({ date: today(-1), start: true })).body.days.length, 1);
  const trip = { status: 'planned', startLocation: ballarat, preferences: {} } as unknown as Trip, day = { id: 'd', date: '2026-12-24' } as TripDay;
  // 23:30 on the 22nd in Melbourne is still two days before; half an hour later it is the day before.
  assert.equal(daysAhead(trip, [day], false, () => true, new Date('2026-12-22T12:30:00Z')).length, 0);
  assert.equal(daysAhead(trip, [day], false, () => true, new Date('2026-12-22T13:00:00Z')).length, 1);
});

test('turned off, it says it is not set up', async () => {
  const { status, body } = await ask({ off: true });
  assert.equal(status, 503);
  assert.equal(body.notConfigured, true);
});

test('distance to an area, a line and a point', () => {
  const outline = area as Array<[number, number]>, shape = { type: 'area' as const, rings: [outline] };
  assert.equal(shapeMetres([[143.74, -37.82]], shape, 1000), 0, 'a stop inside');
  assert.equal(shapeMetres([[143.6, -37.85], [143.9, -37.85]], shape, 1000), 0, 'a road that crosses it with no point inside');
  assert.equal(shapeMetres([[143.6, -37.9], [143.9, -37.9]], shape, 1000), undefined);
  const hole = { type: 'area' as const, rings: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]], [[.4, .4], [.6, .4], [.6, .6], [.4, .6], [.4, .4]]] as Array<Array<[number, number]>> };
  assert.equal(shapeMetres([[.5, .5]], hole, 1000), undefined);
  const near = shapeMetres([[143, -37], [143.1, -37]], { type: 'point', rings: [[[143.05, -37.01]]] }, 5000)!;
  assert.ok(Math.abs(near - 1105) < 10);
});
