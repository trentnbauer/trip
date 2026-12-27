import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '../..');
const out = mkdtempSync(join(tmpdir(), 'trip-demo-test-'));
type Demo = { fetch(path: string, options?: { method?: string; body?: string }): Promise<Response> };
let demo: Demo, fixtures: Record<string, any>;

before(() => {
  execFileSync(process.execPath, [join(root, 'scripts/build-demo.ts'), out], { stdio: 'ignore' });
  const window: any = {};
  const context = vm.createContext({ window, document: { addEventListener() {} }, Response, crypto, structuredClone });
  vm.runInContext(readFileSync(join(out, 'demo/data.js'), 'utf8'), context);
  vm.runInContext(readFileSync(join(out, 'demo/api.js'), 'utf8'), context);
  demo = window.tripDemo;
  fixtures = window.TRIP_DEMO_DATA.fixtures;
});
after(() => rmSync(out, { recursive: true, force: true }));

const call = async (path: string, method = 'GET', body?: unknown) => {
  const response = await demo.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
};

// Each API path the app builds, and whether the demo answers it or says it's switched off.
// A new route in web/app.js fails this test until it is added here (and to web/demo/api.js if the demo should answer it).
const ROUTES: Record<string, 'answered' | 'switched off'> = {
  '/api/trips/': 'answered', '/api/trips': 'answered', '/days/': 'answered', '/days': 'answered', '/stops/': 'answered', '/stops': 'answered',
  '/route-legs': 'answered', '/route-legs/refresh': 'answered', '/visited': 'answered', '/lifecycle': 'answered', '/checklist': 'answered',
  '/revisions': 'answered', '/revisions/': 'switched off', '/removed-stops': 'answered', '/sharing': 'answered', '/share-link': 'switched off', '/codriver-link': 'switched off', '/fuel-estimate': 'answered', '/road-alerts': 'switched off', '/api/auth/me': 'answered', '/api/providers/geocode': 'answered', '/api/providers/places': 'answered', '/api/providers/weather': 'answered', '/api/providers/photos': 'switched off',
  '/api/garage/units': 'switched off', '/api/google-maps': 'switched off',
  '/api/admin/settings': 'answered', '/api/admin/users': 'answered', '/api/admin/security/status': 'answered', '/api/admin/tunnel': 'answered', '/api/admin/env': 'answered', '/api/admin/sso': 'answered', '/api/admin/email': 'answered', '/api/admin/email/test': 'switched off', '/api/auth/sso': 'switched off', '/api/auth/access': 'switched off', '/api/auth/sso/callback': 'switched off', '/api/admin/garage/status': 'answered', '/api/admin/ai-log': 'answered', '/api/admin/garage/test': 'switched off',
  '/photos': 'answered', '/photos/': 'answered', '/original': 'answered', '/track': 'switched off', '/journal': 'answered', '/journal/': 'switched off', '/costs': 'answered', '/costs/': 'switched off',
  '/exports/': 'switched off', '/duplicate': 'switched off', '/apply-suggestion': 'switched off', '/test': 'switched off',
  '/api/auth/': 'switched off', '/api/auth/password': 'switched off', '/api/auth/logout': 'switched off',
  '/api/admin/settings/': 'switched off', '/api/admin/users/': 'switched off', '/api/admin/tunnel/test': 'switched off', '/api/admin/env/export': 'switched off',
  '/api/providers/route': 'switched off', '/api/providers/route-alternatives': 'switched off', '/api/providers/route-matrix': 'answered', '/api/providers/unsealed-roads': 'switched off', '/api/providers/fuel-stations': 'switched off', '/api/providers/roadside': 'switched off', '/api/providers/speed-limits': 'switched off', '/api/providers/google-maps-link': 'switched off',
  '/api/releases': 'answered', '/api/ai/trip-brief': 'switched off', '/api/me/profile': 'switched off', '/api/me/preferences': 'switched off', '/api/me/api-keys': 'switched off', '/api/me/api-keys/': 'switched off',
  '/api/admin/security/test': 'switched off', '/api/admin/security/decisions': 'switched off', '/api/admin/security/decisions/': 'switched off',
};

test('every API path the app calls is known to the demo', () => {
  const app = readFileSync(join(root, 'web/app.js'), 'utf8');
  const used = new Set([...app.matchAll(/'(\/(?:api|days|stops|route-legs|visited|lifecycle|checklist|revisions|removed-stops|sharing|share-link|codriver-link|fuel-estimate|road-alerts|exports|duplicate|apply-suggestion|test|photos|original|track|journal|costs)[a-zA-Z/-]*)'/g)].map(m => m[1]));
  const unknown = [...used].filter(path => !(path in ROUTES));
  assert.deepEqual(unknown, [], 'Add these to ROUTES in web/demo/api.test.ts and answer them in web/demo/api.js if the demo should.');
});

test('the demo answers every read the app makes when it opens a trip', async () => {
  const { trips } = (await call('/api/trips')).body;
  assert.ok(trips.length >= 3);
  assert.equal((await call('/api/auth/me')).body.user.role, 'admin');
  for (const trip of trips) {
    const base = '/api/trips/' + encodeURIComponent(trip.id);
    const { days } = (await call(base + '/days')).body;
    for (const day of days) {
      assert.equal((await call(base + '/days/' + encodeURIComponent(day.id) + '/stops')).status, 200);
      assert.equal((await call(base + '/days/' + encodeURIComponent(day.id) + '/route-legs')).status, 200);
    }
    for (const sub of ['/lifecycle', '/checklist', '/revisions', '/removed-stops', '/photos', '/journal', '/costs']) assert.equal((await call(base + sub)).status, 200, base + sub);
  }
  for (const path of ['/api/admin/settings', '/api/admin/users', '/api/admin/security/status', '/api/admin/tunnel', '/api/admin/env', '/api/admin/sso', '/api/admin/email', '/api/admin/garage/status', '/api/admin/ai-log']) assert.equal((await call(path)).status, 200, path);
});

test('stops, visits, routes, the checklist and finishing a trip change in memory', async () => {
  const trip = fixtures['/api/trips'].trips.find((t: any) => t.name === 'Coast and hills weekend');
  const base = '/api/trips/' + encodeURIComponent(trip.id);
  const [first] = (await call(base + '/days')).body.days;
  const dayBase = base + '/days/' + encodeURIComponent(first.id);
  const before = (await call(dayBase + '/stops')).body.stops.length;

  const added = await call(dayBase + '/stops', 'POST', { name: 'Pier', category: 'photography', durationMinutes: 20, notes: '', location: { label: 'Pier', latitude: -38.5, longitude: 144.0 } });
  assert.equal(added.status, 201);
  const legs = (await call(dayBase + '/route-legs/refresh', 'POST')).body.routeLegs;
  assert.equal(legs.length, before + 1);
  assert.ok(legs.every((l: any) => l.distanceMetres > 0 && l.provider === 'straight-line'));

  const id = encodeURIComponent(added.body.stop.id);
  assert.ok((await call(dayBase + '/stops/' + id + '/visited', 'PATCH', { visited: true })).body.association.visitedAt);
  assert.equal((await call(dayBase + '/stops/' + id, 'PATCH', { notes: 'Sunset', details: null })).status, 200);
  const stops = (await call(dayBase + '/stops')).body.stops;
  assert.equal(stops.at(-1).stop.notes, 'Sunset');
  const reversed = stops.map((s: any) => s.stop.id).reverse();
  await call(dayBase + '/stops', 'PATCH', { orderedStopIds: reversed });
  assert.deepEqual((await call(dayBase + '/stops')).body.stops.map((s: any) => s.stop.id), reversed);
  assert.equal((await call(dayBase + '/stops/' + id, 'DELETE')).status, 204);
  assert.equal((await call(dayBase + '/stops')).body.stops.length, before);

  const item = (await call(base + '/checklist', 'POST', { text: 'Fill the cooler' })).body.item;
  assert.ok((await call(base + '/checklist/' + item.id, 'PATCH', { completed: true })).body.item.completedAt);
  assert.equal((await call(base + '/checklist/' + item.id, 'DELETE')).status, 204);

  assert.equal((await call(base + '/start', 'POST', { startOdometer: 100, odometerUnit: 'km' })).body.phase, 'underway');
  const done = (await call(base + '/complete', 'POST', { endOdometer: 350 })).body;
  assert.equal(done.outcome.distanceMetres, 250000);
  assert.equal(done.outcome.distanceSource, 'odometer');
  assert.equal((await call('/api/trips')).body.trips.find((t: any) => t.id === trip.id).status, 'completed');
  assert.equal((await call(base + '/reopen', 'POST', {})).body.phase, 'underway');
});

test('days are added and removed, and a stop moves between them, in memory', async () => {
  const trip = fixtures['/api/trips'].trips.find((t: any) => t.name === 'Coast and hills weekend');
  const base = '/api/trips/' + encodeURIComponent(trip.id) + '/days', count = (await call(base)).body.days.length;
  const { day } = (await call(base, 'POST', { dayNumber: count + 1, notes: '' })).body;
  const [first] = (await call(base)).body.days, from = base + '/' + encodeURIComponent(first.id) + '/stops', to = base + '/' + encodeURIComponent(day.id) + '/stops';
  const id = (await call(from)).body.stops[0].stop.id;
  assert.equal((await call(from + '/' + encodeURIComponent(id), 'PATCH', { dayId: day.id })).status, 200);
  assert.ok((await call(from)).body.stops.every((s: any) => s.stop.id !== id));
  assert.deepEqual((await call(to)).body.stops.map((s: any) => s.stop.id), [id]);
  assert.equal((await call(base + '/' + encodeURIComponent(day.id), 'DELETE')).status, 204);
  assert.deepEqual((await call(base)).body.days.map((d: any) => d.dayNumber), Array.from({ length: count }, (_, i) => i + 1));
});

test('the demo puts the stops of several days in a new order', async () => {
  const trip = (await call('/api/trips')).body.trips.find((x: any) => x.name === 'Coast and hills weekend'), days = (await call(`/api/trips/${trip.id}/days`)).body.days;
  const ids = async (day: any) => (await call(`/api/trips/${trip.id}/days/${day.id}/stops`)).body.stops.map((x: any) => x.stop.id);
  const [one, two] = [await ids(days[0]), await ids(days[1])];
  assert.equal((await call(`/api/trips/${trip.id}/stops`, 'PATCH', { days: [{ dayId: days[0].id, orderedStopIds: [two[0], ...one] }, { dayId: days[1].id, orderedStopIds: two.slice(1) }] })).status, 200);
  assert.deepEqual([await ids(days[0]), await ids(days[1])], [[two[0], ...one], two.slice(1)]);
});

test('Share with people opens in the demo', async () => {
  const id = (await call('/api/trips')).body.trips[0].id;
  const answer = await call('/api/trips/' + encodeURIComponent(id) + '/sharing');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.people, []);
});

test('place search finds the sample places', async () => {
  const { data } = (await call('/api/providers/places', 'POST', { query: 'lighthouse', limit: 10 })).body;
  assert.ok(data.length >= 1 && data.every((p: any) => /lighthouse/i.test(p.name + p.location.label)));
  const near = data[0].location, eat = (await call('/api/providers/places', 'POST', { query: '', near, radiusMetres: 20000, categories: ['cafe', 'lunch'], limit: 50 })).body.data;
  assert.ok(eat.every((p: any) => ['cafe', 'lunch'].includes(p.category)), 'the meal warnings only list places to eat');
  assert.ok((await call('/api/providers/geocode', 'POST', { query: 'torquay', limit: 5 })).body.data.length >= 1);
});

test('anything else says it is switched off in the demo', async () => {
  for (const [path, method] of [['/api/trips', 'POST'], ['/api/auth/login', 'POST'], ['/api/admin/settings', 'PATCH'], ['/api/admin/env/export', 'PUT']] as const) {
    const answer = await call(path, method, {});
    assert.equal(answer.status, 403, path);
    assert.match(answer.body.error, /demo/);
  }
});

test('the demo deletes a sample trip until the page is reloaded', async () => {
  // Last in the file: the trip stays gone for the tests after it.
  const ids = (await call('/api/trips')).body.trips.map((t: { id: string }) => t.id);
  assert.equal((await call('/api/trips/' + encodeURIComponent(ids[0]), 'DELETE')).status, 204);
  assert.deepEqual((await call('/api/trips')).body.trips.map((t: { id: string }) => t.id), ids.slice(1));
});

test('a removed stop is listed and can be put back', async () => {
  const trip = fixtures['/api/trips'].trips[0], base = '/api/trips/' + encodeURIComponent(trip.id);
  const day = (await call(base + '/days')).body.days.at(-1), stops = base + '/days/' + encodeURIComponent(day.id) + '/stops';
  const { stop } = (await call(stops, 'POST', { name: 'Old mill', category: 'attraction', durationMinutes: 20, location: { label: 'Old mill', latitude: -37, longitude: 144 } })).body;
  await call(stops + '/' + stop.id, 'DELETE');
  const { removedStops } = (await call(base + '/removed-stops')).body;
  assert.deepEqual([removedStops[0].stop.name, removedStops[0].dayNumber], ['Old mill', day.dayNumber]);
  assert.equal((await call(base + '/removed-stops/' + stop.id, 'POST')).status, 201);
  assert.equal((await call(stops)).body.stops.at(-1).stop.id, stop.id);
  assert.ok(!(await call(base + '/removed-stops')).body.removedStops.some((x: any) => x.stop.id === stop.id));
});
