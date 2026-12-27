// The security review of people, sharing and imports (plan.md, Phase 5) as tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { openActivityLogStore } from '../activity-log.ts';
import { createHandler } from '../app.ts';
import { Auth } from '../auth.ts';
import type { ProviderApiOptions } from '../providers/api.ts';
import { createSecretBox } from '../settings.ts';
import { backupTripDatabase } from './backup.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openTripCostStore } from './costs.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { openJournalStore } from './journal-store.ts';
import { parseGpxTrack } from './gpx.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { createPhotoThumbnail } from './photo-thumbnail.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';

const HOME = { label: '1 Private Street', latitude: -37.8, longitude: 144.9 };
const PREFS = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
/** What the page of a read-only link holds. */
const sharedData = (html: string) => JSON.parse(/id="shared-trip">(.*?)<\/script>/.exec(html)![1]);
const GPX = '<gpx><trk><trkseg><trkpt lat="0" lon="0"></trkpt><trkpt lat="0.01" lon="0.01"></trkpt></trkseg></trk></gpx>';

async function setup(t: TestContext, providers?: ProviderApiOptions) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-sharing-')), path = join(dir, 'trips.sqlite');
  const store = openTripStore(path);
  const stores = { journalStore: openJournalStore(path), costStore: openTripCostStore(path), completionStore: openTripCompletionStore(path), photoStore: openTripPhotoStore(path), trackStore: openTripTrackStore(path), garageVehicleStore: openTripGarageVehicleStore(path), activityLog: openActivityLogStore(path) };
  const quiet = console.log, warn = console.warn; console.log = console.warn = () => {};
  const auth = new Auth({ store });
  const server = createServer(createHandler({ tripStore: store, auth, secretBox: createSecretBox({}, dir), providers, ...stores })).listen(0, '127.0.0.1');
  console.log = quiet; console.warn = warn;
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { for (const s of Object.values(stores)) s.close(); store.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, url: string, cookie?: string, body?: unknown, type = 'application/json') => {
    const res = await fetch(base + url, { method, headers: { ...(body === undefined ? {} : { 'content-type': type }), ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, text, body: json };
  };
  const person = (name: string, role: 'admin' | 'member', displayName?: string) => {
    const user = store.createUser({ name, role, displayName }), token = name + '-session';
    store.createSession(createHash('sha256').update(token).digest('hex'), user.id, new Date(Date.now() + 864e5).toISOString());
    return { id: user.id, cookie: 'trip_session=' + token };
  };
  const people = { ada: person('ada@example.com', 'admin'), bob: person('bob@example.com', 'member', 'Bob'), cat: person('cat@example.com', 'member', 'Cat'), eve: person('eve@example.com', 'member') };
  const makeTrip = async (cookie: string, name: string) => (await call('POST', '/api/trips', cookie, { name, startLocation: HOME, preferences: PREFS })).body.trip.id as string;
  return { path, store, stores, base, call, person, makeTrip, log: () => stores.activityLog.list(), ...people };
}

// Every route below /api/trips/:id, by its first word.
const ROUTES = ['', 'duplicate', 'days', 'days/x', 'days/x/schedule', 'days/x/stops', 'days/x/stops/x', 'days/x/stops/x/visited', 'stops', 'days/x/route-legs', 'days/x/route-legs/refresh', 'revisions', 'revisions/x', 'removed-stops', 'removed-stops/x',
  'fuel-estimate', 'road-alerts', 'progress', 'ideas', 'checklist', 'checklist/x', 'costs', 'costs/x', 'journal', 'journal/x', 'journal/timeline', 'journal/export.html', 'lifecycle', 'start', 'complete', 'reopen',
  'photos', 'photos/x', 'photos/x/original', 'photos/x/thumbnail', 'track', 'track/x', 'track/x/original', 'garage-vehicle', 'garage-vehicle/fuel-summary', 'garage-checklist', 'garage-return',
  'exports/google-maps.csv', 'exports/itinerary.kml', 'exports/itinerary.kmz', 'exports/itinerary.gpx', 'exports/itinerary.json', 'exports/itinerary.ics', 'suggest-itinerary', 'apply-suggestion', 'sharing', 'share-link', 'codriver-link', 'not-a-route'];

test('the route list used here names every trip route in the code', () => {
  const dir = new URL('./', import.meta.url), known = new Set(ROUTES.map(r => r.split('/')[0]));
  for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    const code = readFileSync(new URL(file, dir), 'utf8');
    const words = [...code.matchAll(/parts\[1\] [!=]== '([a-z-]+)'/g), ...code.matchAll(/match\[2\] [!=]== '\/([a-z-]+)'/g), ...code.matchAll(/\\\/trips\\\/\(\[\^\/\]\+\)\\\/\(?([a-z|-]+)/g)].flatMap(m => m[1].split('|'));
    for (const word of words) assert.ok(known.has(word), `${file}: add /${word} to ROUTES so its access is tested`);
  }
});

test('a trip someone can’t see answers 404 on every route, the same as a trip that doesn’t exist', async t => {
  const { call, makeTrip, bob, eve } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Bob trip');
  for (const route of ROUTES) for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    const at = (trip: string) => call(method, `/api/trips/${trip}${route && '/' + route}`, eve.cookie, method === 'GET' ? undefined : {});
    const theirs = await at(id), none = await at('00000000-0000-4000-8000-000000000000');
    assert.equal(theirs.status, 404, `${method} /${route}`);
    assert.equal(none.text, theirs.text, `${method} /${route} doesn’t tell the two apart`);
    assert.equal(none.status, 404);
  }
  assert.equal((await call('GET', `/api/trips/${id}`, bob.cookie)).status, 200, 'and it is untouched');
});

test('someone who can only view a trip can’t change it on any route, or open its old versions', async t => {
  const { call, makeTrip, bob, cat } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Bob trip');
  await call('PATCH', `/api/trips/${id}`, bob.cookie, { name: 'Bob trip, renamed' });
  assert.equal((await call('PUT', `/api/trips/${id}/sharing`, bob.cookie, { shares: [{ userId: cat.id, access: 'view' }] })).status, 200);
  for (const route of ROUTES) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    assert.ok([403, 405].includes((await call(method, `/api/trips/${id}${route && '/' + route}`, cat.cookie, {})).status), `${method} /${route}`);
  assert.equal((await call('GET', `/api/trips/${id}`, bob.cookie)).body.trip.name, 'Bob trip, renamed');
  const revisions = (await call('GET', `/api/trips/${id}/revisions`, cat.cookie)).body.revisions;
  assert.ok(revisions.length);
  assert.equal((await call('GET', `/api/trips/${id}/revisions/${revisions[0].id}`, cat.cookie)).status, 403);
  assert.equal((await call('GET', `/api/trips/${id}/revisions/${revisions[0].id}`, bob.cookie)).status, 200);
  for (const [cookie, status] of [[cat.cookie, 403], [bob.cookie, 200]] as const) assert.equal((await call('GET', `/api/trips/${id}/removed-stops`, cookie)).status, status, 'removed stops keep their notes');
});

test('another trip’s parts can’t be reached through a trip of your own', async t => {
  const { call, makeTrip, bob, eve } = await setup(t);
  const theirs = '/api/trips/' + await makeTrip(bob.cookie, 'Bob trip'), mine = '/api/trips/' + await makeTrip(eve.cookie, 'Eve trip');
  const day = (await call('POST', theirs + '/days', bob.cookie, { dayNumber: 1, notes: 'private' })).body.day.id;
  const myDay = (await call('POST', mine + '/days', eve.cookie, { dayNumber: 1, notes: '' })).body.day.id;
  const stop = (await call('POST', `${theirs}/days/${day}/stops`, bob.cookie, { name: 'Lorne', category: 'beach', durationMinutes: 30, location: { label: 'Lorne', latitude: -38.5, longitude: 143.9 } })).body.stop.id;
  const parts: Record<string, string> = {
    ['/days/' + day]: 'GET PATCH DELETE', [`/days/${day}/stops`]: 'GET POST PATCH', [`/days/${day}/stops/${stop}`]: 'GET PATCH DELETE', [`/days/${myDay}/stops/${stop}`]: 'GET PATCH DELETE',
    [`/days/${myDay}/stops/${stop}/visited`]: 'PATCH', [`/days/${day}/route-legs`]: 'GET',
    ['/checklist/' + (await call('POST', theirs + '/checklist', bob.cookie, { text: 'Pack' })).body.item.id]: 'PATCH DELETE',
    ['/journal/' + (await call('POST', theirs + '/journal', bob.cookie, { body: 'Dear diary' })).body.id]: 'PATCH DELETE',
    ['/costs/' + (await call('POST', theirs + '/costs', bob.cookie, { category: 'food', amount: 5 })).body.id]: 'DELETE',
    ['/revisions/' + (await call('POST', theirs + '/revisions', bob.cookie, {})).body.revision.id]: 'GET',
  };
  const track = '/track/' + (await call('POST', theirs + '/track', bob.cookie, GPX, 'application/gpx+xml')).body.id;
  parts[track] = 'GET DELETE'; parts[track + '/original'] = 'GET';
  for (const [part, methods] of Object.entries(parts)) {
    assert.doesNotMatch(part, /undefined/, 'the part was made');
    for (const method of methods.split(' '))
      assert.equal((await call(method, mine + part, eve.cookie, method === 'GET' ? undefined : part.endsWith('/visited') ? { visited: true } : part.startsWith('/checklist/') ? { completed: true } : { body: 'x' })).status, 404, `${method} ${part}`);
  }
  for (const [route, body] of [['/journal', { body: 'x', dayId: day }], ['/costs', { category: 'food', amount: 1, dayId: day }]] as const)
    assert.equal((await call('POST', mine + route, eve.cookie, body)).status, 400, 'nor attached to: ' + route);
});

test('sharing, links, deletions and an admin’s changes to someone else’s trip are in the activity log', async t => {
  const { call, makeTrip, log, ada, bob, cat } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id;
  await call('PATCH', url, bob.cookie, { name: 'Coast' });
  assert.deepEqual(log(), [], 'an owner’s own edits are not');
  await call('PATCH', url, ada.cookie, { name: '' });
  assert.deepEqual(log(), [], 'nor is a change that was refused');
  await call('PATCH', url, ada.cookie, { name: 'Coast' });
  await call('PATCH', url, ada.cookie, { name: 'Coast' });
  assert.deepEqual(log().map(e => [e.type, e.actorName]), [['trip_changed_by_admin', 'ada@example.com']], 'once, not once per edit');
  await call('PUT', url + '/sharing', bob.cookie, { shares: [{ userId: cat.id, access: 'view' }] });
  const made = await call('POST', url + '/share-link', bob.cookie, {});
  await call('DELETE', url + '/share-link', ada.cookie);
  await call('DELETE', url, ada.cookie);
  const events = log();
  assert.deepEqual(events.map(e => e.type).sort(), ['trip_changed_by_admin', 'trip_deleted', 'trip_sharing_changed', 'trip_sharing_changed', 'trip_sharing_changed']);
  assert.ok(events.every(e => e.summary.includes('Coast')));
  assert.equal(JSON.stringify(events).includes(made.body.path.slice(8)), false, 'the link itself is never logged');
});

test('a read-only link leaves out where the trip starts and ends, and stops near them, unless asked', async t => {
  const { store, call, makeTrip, bob } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id;
  const day = store.createDay(id, { dayNumber: 1, notes: '', startLocation: HOME });
  const add = (name: string, latitude: number, longitude: number, order: number) => store.addStopToDay(day.id, store.createStop({ name, category: 'rest', durationMinutes: 5, location: { label: name + ' label', latitude, longitude }, origin: 'manual' }).id, order);
  add('Corner shop', -37.801, 144.9, 1); add('Lorne', -38.54, 143.97, 2); add('Apollo Bay', -38.75, 143.67, 3);
  const open = async (body: unknown) => (await call('GET', (await call('POST', url + '/share-link', bob.cookie, body)).body.path)).text;
  const hidden = await open({});
  for (const secret of ['Private Street', 'Corner shop', '-37.8']) assert.equal(hidden.includes(secret), false, secret);
  assert.match(hidden, /Lorne/);
  const shown = await open({ showHome: true });
  for (const text of ['Private Street', 'Corner shop', '-37.8']) assert.ok(shown.includes(text), text);
  assert.equal((await call('POST', url + '/share-link', bob.cookie, { showHome: 'yes' })).status, 400);
  assert.equal((await open({})).includes('Private Street'), false, 'a new link starts hidden again');
});

test('the map on a read-only link has no road, distance or place that leads to where the trip starts and ends', async t => {
  const { store, call, makeTrip, bob } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id;
  const day = store.createDay(id, { dayNumber: 1, notes: '' }), back = store.createDay(id, { dayNumber: 2, notes: '', startTime: '08:15' });
  const add = (dayId: string, name: string, latitude: number, longitude: number, order: number) => {
    const stop = store.createStop({ name, category: 'rest', durationMinutes: 5, location: { label: name, latitude, longitude }, origin: 'manual' });
    store.addStopToDay(dayId, stop.id, order);
    return stop;
  };
  const shop = add(day.id, 'Corner shop', -37.801, 144.9, 1), lorne = add(day.id, 'Lorne', -38.54, 143.97, 2), apollo = add(day.id, 'Apollo <Bay>', -38.75, 143.67, 3), otway = add(back.id, 'Otway', -38.85, 143.51, 1);
  const OLD_HOME = { label: 'Old house', latitude: -37.7, longitude: 145.1 };
  const leg = (order: number, from: typeof HOME, to: typeof HOME, geometry: string, distanceMetres: number, toStopId?: string) =>
    ({ order, fromLocation: from, toLocation: to, distanceMetres, durationSeconds: 60, provider: 'test', calculatedAt: '2026-12-01T00:00:00Z', geometry, ...(toStopId ? { toStopId } : {}) });
  store.replaceRouteLegs(day.id, [leg(1, HOME, shop.location, 'HOMEROAD', 100, shop.id), leg(2, shop.location, lorne.location, 'SHOPROAD', 141_000, lorne.id), leg(3, lorne.location, apollo.location, 'COASTROAD', 45_000, apollo.id)], { snapshot: false });
  // The drive back was saved before the trip's start was moved.
  store.replaceRouteLegs(back.id, [{ ...leg(1, otway.location, OLD_HOME, 'OLDROAD', 230_000), fromStopId: otway.id }], { snapshot: false });
  const open = async (body: unknown) => {
    const html = (await call('GET', (await call('POST', url + '/share-link', bob.cookie, body)).body.path)).text;
    const { answers } = sharedData(html);
    return { html, trip: answers['/api/trips'].trips[0], days: answers['/api/trips/shared/days'].days, at: (day: string, what: string) => answers[`/api/trips/shared/days/${day}/${what}`] };
  };
  const hidden = await open({});
  for (const secret of ['HOMEROAD', 'SHOPROAD', 'OLDROAD', '-37.8', '144.9', '-37.7', '145.1', 'Corner', 'Private', 'Old house', '141000', '230000', lorne.id, day.id, id]) assert.equal(hidden.html.includes(secret), false, secret);
  assert.equal(hidden.trip.startLocation, undefined);
  assert.deepEqual(hidden.at('d1', 'stops').stops.map((s: any) => [s.stop.id, s.stop.name]), [['s1', 'Lorne'], ['s2', 'Apollo <Bay>']]);
  assert.deepEqual(hidden.at('d1', 'route-legs').routeLegs.map((l: any) => [l.geometry, l.distanceMetres, l.toStopId]), [['COASTROAD', 45_000, 's2']]);
  assert.deepEqual(hidden.at('d2', 'route-legs').routeLegs, [], 'no drive to the old start');
  assert.deepEqual(hidden.days.map((d: any) => [d.untimed, d.startTime]), [[true, undefined], [undefined, '08:15']], 'arrival times would give away how long the drive from home is');
  assert.match(hidden.html, /Drives to and from where it starts and ends are left out/);
  const shown = await open({ showHome: true });
  for (const text of ['HOMEROAD', 'SHOPROAD', 'COASTROAD', '141000']) assert.ok(shown.html.includes(text), text);
  assert.deepEqual(shown.trip.startLocation, HOME);
  assert.equal(shown.days[0].untimed, undefined);
  assert.doesNotMatch(shown.html, /are left out/);
});

const TOWN = { label: 'Middletown, Victoria', latitude: -37.75, longitude: 144.95 };
/** An address search that knows one town, and roads that name the places they join. */
const townProviders = (asked: any[] = []): ProviderApiOptions => {
  const metadata = { provider: 'test', retrievedAt: '2026-12-01T00:00:00Z' };
  return {
    geocoding: { search: async () => ({ data: [], metadata }), reverse: async () => ({ data: [{ ...TOWN, providerPlaceId: 'TOWNID' }], metadata }) },
    routing: { route: async (from, to, options) => { asked.push({ from, to, options }); return { data: { fromLocation: from, toLocation: to, distanceMetres: 90_000, durationSeconds: 3600, provider: 'test', calculatedAt: metadata.retrievedAt, geometry: `ROAD ${from.latitude} ${to.latitude}` } as any, metadata }; } },
  };
};

test('a link shows the middle of the town instead of where the trip starts and ends, and works everything out from there', async t => {
  const asked: any[] = [], { store, call, makeTrip, bob } = await setup(t, townProviders(asked));
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id;
  const day = store.createDay(id, { dayNumber: 1, notes: '', arriveTime: '17:00' }), back = store.createDay(id, { dayNumber: 2, notes: '', startTime: '08:15' });
  const add = (dayId: string, name: string, latitude: number, longitude: number, order: number) => {
    const stop = store.createStop({ name, category: 'rest', durationMinutes: 30, location: { label: name, latitude, longitude }, origin: 'manual' });
    store.addStopToDay(dayId, stop.id, order);
    return stop;
  };
  const lorne = add(day.id, 'Lorne', -38.54, 143.97, 1), otway = add(back.id, 'Otway', -38.85, 143.51, 1), shop = add(back.id, 'Corner shop', -37.801, 144.9, 2);
  const leg = (from: any, to: any, geometry: string, durationSeconds: number, toStopId?: string) => ({ order: 1, fromLocation: from, toLocation: to, distanceMetres: 123_457, durationSeconds, provider: 'test', calculatedAt: '2026-12-01T00:00:00Z', geometry, ...(toStopId ? { toStopId } : {}) });
  store.replaceRouteLegs(day.id, [leg(HOME, lorne.location, 'HOMEROAD', 7260, lorne.id)], { snapshot: false });
  store.replaceRouteLegs(back.id, [leg(lorne.location, otway.location, 'COASTROAD', 3000, otway.id), { ...leg(otway.location, shop.location, 'SHOPROAD', 7000, shop.id), order: 2 }, { ...leg(shop.location, HOME, 'LASTROAD', 60), order: 3, fromStopId: shop.id }], { snapshot: false });
  assert.equal(store.listDays(id)[0].startTime, '14:59', 'worked out from the real drive');
  for (const kind of ['share-link', 'codriver-link']) {
    const html = (await call('GET', (await call('POST', `${url}/${kind}`, bob.cookie, {})).body.path)).text, { answers, note } = sharedData(html);
    for (const secret of ['Private', '-37.8', '144.9,', '144.9}', 'Corner', 'HOMEROAD', 'SHOPROAD', 'LASTROAD', '123457,"durationSeconds":7', '7260', '14:59', 'TOWNID']) assert.equal(html.includes(secret), false, `${kind}: ${secret}`);
    assert.deepEqual(answers['/api/trips'].trips[0].startLocation, TOWN);
    const { days } = answers['/api/trips/shared/days'], drives = (day: string) => answers[`/api/trips/shared/days/${day}/route-legs`].routeLegs.map((l: any) => [l.geometry, l.durationSeconds, !!l.toStopId]);
    assert.deepEqual(drives('d1'), [['ROAD -37.75 -38.54', 3600, true]]);
    assert.deepEqual(drives('d2'), [['COASTROAD', 3000, true], ['ROAD -38.85 -37.75', 3600, false]], 'the shop near home is part of the town');
    assert.deepEqual(days.map((d: any) => d.startTime), ['16:00', '08:15'], 'arriving at 17:00 after the drive from the town');
    assert.match(note, /middle of the town/);
    assert.doesNotMatch(note, /left out/);
  }
  assert.ok(asked.every(({ from, to }) => ![from, to].some(l => l.latitude === HOME.latitude)));
  assert.equal(asked[0].options.avoidTolls, true);
});

test('a co-driver link can navigate to the trip’s stops and mark them visited, and nothing else', async t => {
  const asked: any[] = [], { store, base, call, makeTrip, bob } = await setup(t, townProviders(asked));
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id, other = await makeTrip(bob.cookie, 'Other');
  const add = (trip: string, name: string, latitude: number) => {
    const day = store.listDays(trip)[0] ?? store.createDay(trip, { dayNumber: 1, notes: '' });
    const stop = store.createStop({ name, category: 'rest', durationMinutes: 5, location: { label: name, latitude, longitude: 143.97 }, notes: 'STOPNOTE', bookingReference: 'BOOKINGREF', origin: 'manual' });
    store.addStopToDay(day.id, stop.id, store.listDayStops(day.id).length + 1);
    return { day: day.id, id: stop.id, visited: () => store.listDayStops(day.id).find(s => s.stop.id === stop.id)?.association.visitedAt };
  };
  const lorne = add(id, 'Lorne', -38.54), apollo = add(id, 'Apollo Bay', -38.75), theirs = add(other, 'Elsewhere', -36);
  assert.equal((await call('POST', url + '/codriver-link', undefined, {})).status, 401);
  const { path } = (await call('POST', url + '/codriver-link', bob.cookie, {})).body, readOnly = (await call('POST', url + '/share-link', bob.cookie, {})).body.path;
  const res = await fetch(base + path), html = await res.text(), page = sharedData(html);
  assert.match(res.headers.get('content-security-policy')!, /connect-src 'self' https:\/\/tiles\.openfreemap\.org;/);
  for (const secret of ['STOPNOTE', 'BOOKINGREF', id, lorne.id, lorne.day, path.slice(8)]) assert.equal(html.includes(secret), false, secret);
  assert.ok(page.drive);
  assert.equal(sharedData((await call('GET', readOnly)).text).drive, undefined);
  const stops = (html: string) => sharedData(html).answers['/api/trips/shared/days/d1/stops'].stops, [first, second] = stops(html).map((s: any) => s.stop.id);
  const visit = (body: unknown, at = path) => call('PATCH', at + '/visited', undefined, body);

  const visitedAt = '2026-12-01T01:02:03.000Z';
  assert.deepEqual((await visit({ stop: first, visited: true, visitedAt })).body, { association: { visitedAt } });
  assert.equal(lorne.visited(), visitedAt);
  assert.equal(stops((await call('GET', path)).text)[0].association.visitedAt, visitedAt, 'and it is there after a reload');
  assert.equal((await call('GET', readOnly)).text.includes('visitedAt'), false);
  await visit({ stop: first, visited: false });
  assert.equal(lorne.visited(), undefined);
  store.reorderDayStops(lorne.day, [apollo.id, lorne.id]);
  await visit({ stop: second, visited: true });
  assert.deepEqual([lorne.visited(), !!apollo.visited()], [undefined, true], 'the same stop, though the plan was changed under the open page');

  for (const body of [undefined, [], {}, { stop: first }, { stop: 1, visited: true }, { stop: first, visited: 'yes' }, { stop: first, visited: true, visitedAt: 'now' }]) assert.equal((await visit(body)).status, 400, JSON.stringify(body));
  for (const stop of [lorne.id, theirs.id, 's1']) assert.equal((await visit({ stop, visited: true })).status, 404, stop);
  assert.equal((await visit({ stop: first, visited: true }, readOnly)).status, 403, 'a read-only link can’t');
  assert.equal((await call('POST', readOnly + '/route', undefined, {})).status, 403);
  for (const method of ['POST', 'PUT', 'DELETE', 'GET']) assert.equal((await call(method, path + '/visited', undefined, method === 'GET' ? undefined : {})).status, 405, method);
  for (const at of ['/stops', '/visited/x', '/route/x', '/']) assert.ok([404, 405].includes((await call('PATCH', path + at, undefined, {})).status), at);

  const from = { latitude: -37.5, longitude: 144 }, route = (to: unknown, start: unknown = from) => call('POST', path + '/route', undefined, { from: start, to });
  asked.length = 0;
  store.saveUserPreferences(store.listTripSharing().get(id)!.ownerId!, { avoidTolls: false });
  assert.equal((await route({ latitude: -38.54, longitude: 143.97 })).body.data.geometry, 'ROAD -37.5 -38.54');
  assert.deepEqual(asked[0].options, { avoidTolls: false, roadSurface: 'any' }, 'as whoever owns the trip set them');
  assert.equal((await route({ latitude: -36, longitude: 143.97 })).status, 404, 'only to a stop of this trip');
  assert.equal((await route({ latitude: -38.54, longitude: 143.97 }, { latitude: 'x' })).status, 400);
  assert.equal(asked.length, 1);

  store.update({ ...store.get(id)!, status: 'completed' });
  assert.equal((await visit({ stop: first, visited: true })).status, 403, 'a finished trip stays as it was');
  assert.equal(sharedData((await call('GET', path)).text).drive, undefined, 'and is only shown');
  store.update({ ...store.get(id)!, status: 'planned' });
  await call('DELETE', url + '/codriver-link', bob.cookie);
  assert.equal((await visit({ stop: first, visited: true })).status, 403);
  assert.equal((await call('GET', path)).status, 404);
  assert.equal((await call('GET', readOnly)).status, 200, 'the read-only link stays');
  assert.equal(lorne.visited(), undefined);
});

test('a co-driver link can’t mark a stop near home that it doesn’t show, or save visits without end', async t => {
  const { store, call, makeTrip, bob } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast'), day = store.createDay(id, { dayNumber: 1, notes: '' });
  const add = (latitude: number, longitude: number, order: number) => { const stop = store.createStop({ name: 'Stop', category: 'rest', durationMinutes: 5, location: { label: 'x', latitude, longitude }, origin: 'manual' }); store.addStopToDay(day.id, stop.id, order); return stop.id; };
  const near = add(-37.801, 144.9, 1), far = add(-38.5, 143.9, 2), { path } = (await call('POST', `/api/trips/${id}/codriver-link`, bob.cookie, {})).body;
  const idOf = (stop: string) => createHash('sha256').update([path.slice(8), day.id, stop].join(' ')).digest('base64url').slice(0, 22);
  assert.equal((await call('PATCH', path + '/visited', undefined, { stop: idOf(near), visited: true })).status, 404);
  const statuses: number[] = [];
  for (let i = 0; i <= 100; i++) statuses.push((await call('PATCH', path + '/visited', undefined, { stop: idOf(far), visited: i % 2 === 0 })).status);
  assert.deepEqual([statuses[0], statuses[99], statuses[100]], [200, 200, 429]);
});

test('a read-only link holds only the fields it shows', async t => {
  const { store, call, makeTrip, bob } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast </script> {data}'), url = '/api/trips/' + id;
  const day = store.createDay(id, { dayNumber: 1, notes: 'DAYNOTE' });
  const stop = store.createStop({ name: 'Lorne', category: 'rest', durationMinutes: 5, location: { label: 'Lorne', latitude: -38.54, longitude: 143.97, providerPlaceId: 'PROVIDERID' }, notes: 'STOPNOTE', mustArriveBy: '19:47', bookingReference: 'BOOKINGREF', description: 'ABOUTTEXT', details: { address: 'x', website: 'https://example.com/SITE', source: { provider: 'test' } }, origin: 'manual' });
  store.addStopToDay(day.id, stop.id, 1);
  await call('PATCH', `${url}/days/${day.id}/stops/${stop.id}/visited`, bob.cookie, { visited: true });
  await call('POST', url + '/journal', bob.cookie, { body: 'DIARY' });
  const html = (await call('GET', (await call('POST', url + '/share-link', bob.cookie, {})).body.path)).text;
  for (const secret of ['DAYNOTE', 'STOPNOTE', 'BOOKINGREF', '19:47', 'ABOUTTEXT', 'SITE', 'PROVIDERID', 'DIARY', 'visitedAt', 'bob@example.com', 'Bob', id, stop.id]) assert.equal(html.includes(secret), false, secret);
  assert.equal(sharedData(html).answers['/api/trips'].trips[0].name, 'Coast </script> {data}', 'a name can’t end the page’s data early');
});

test('the shared page is the planner, may load only what the map needs, and its files need no sign-in', async t => {
  const { call, makeTrip, bob, base } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast');
  const res = await fetch(base + (await call('POST', `/api/trips/${id}/share-link`, bob.cookie, {})).body.path), html = await res.text(), csp = res.headers.get('content-security-policy')!;
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self' https:\/\/unpkg\.com\/maplibre-gl@5\.24\.1\/dist\/maplibre-gl\.js 'sha256-[^']+';/);
  assert.match(csp, /connect-src https:\/\/tiles\.openfreemap\.org;/, 'nothing on this server');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer', 'the secret address is not passed on');
  assert.match(html, /id="itinerary"/);
  assert.match(html, /content="noindex"/);
  const files = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|svg)[^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(files.map(f => f.split('?')[0]).sort(), ['app.js', 'favicon.svg', 'hours.js', 'map.js', 'phone.css', 'polyline.js', 'shared.js', 'styles.css'].map(f => '/shared/' + f));
  assert.ok(html.indexOf('/shared/shared.js') < html.indexOf('/shared/app.js'), 'the answers are there before the app asks');
  for (const file of files) assert.equal((await fetch(base + file)).status, 200, file);
});

/** A finished day from home: past a shop near it, to two stops, with a road recorded all the way there and back. */
async function finishedTrip(t: TestContext, providers = townProviders()) {
  const all = await setup(t, providers), { store, stores, call, makeTrip, bob } = all;
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id, T = '2026-12-12T';
  await call('PATCH', url, bob.cookie, { preferences: { timeZone: 'Australia/Melbourne' } });
  const day = store.createDay(id, { dayNumber: 1, notes: 'DAYNOTE', date: '2026-12-01' }), at = (time: string) => new Date(`${T}${time}+11:00`).toISOString();
  const add = (name: string, latitude: number, longitude: number, order: number, visited?: string) => {
    const stop = store.createStop({ name, category: 'rest', durationMinutes: 30, location: { label: name + ' label', latitude, longitude }, notes: 'STOPNOTE', bookingReference: 'BOOKINGREF', origin: 'manual' });
    store.addStopToDay(day.id, stop.id, order);
    if (visited) store.setStopVisited(day.id, stop.id, true, visited);
    return stop;
  };
  const shop = add('Corner shop', -37.801, 144.9, 1, at('08:10:00')), lorne = add('Lorne', -38.54, 143.97, 2, at('10:31:22'));
  add('Skipped falls', -38.6, 143.9, 3); add('Apollo Bay', -38.75, 143.67, 4, at('12:05:00'));
  const track = (points: Array<[number, number, string]>) => {
    const gpx = Buffer.from(`<gpx><trk><trkseg>${points.map(([lat, lon, time]) => `<trkpt lat="${lat}" lon="${lon}"><time>${at(time)}</time></trkpt>`).join('')}</trkseg></trk></gpx>`);
    return stores.trackStore.create(id, gpx, parseGpxTrack(gpx));
  };
  const photo = async (dot: number, position?: { latitude: number; longitude: number }) => {
    const data = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: { r: dot, g: 90, b: 90 } } }).jpeg().withExif({ IFD0: { Make: 'TESTCAM' }, IFD3: { GPSLatitude: '38/1 32/1 24/1', GPSLatitudeRef: 'S' } }).toBuffer();
    return stores.photoStore.create({ tripId: id, dayId: day.id, upload: validatePhotoUpload(data, 'image/jpeg'), metadata: { takenAt: T + '10:40:00', ...position }, data, thumbnail: await createPhotoThumbnail(data), placementMethod: position ? 'gps' : 'unassigned' });
  };
  const finish = () => call('POST', url + '/complete', bob.cookie, { actualStartedAt: at('07:41:00'), actualEndedAt: at('19:47:00'), completedAt: at('19:50:00') });
  const open = async (path: string) => { const { text, status } = await call('GET', path); return { html: text, status, answers: status === 200 ? sharedData(text).answers : undefined, data: status === 200 ? sharedData(text) : undefined }; };
  return { ...all, id, url, day, at, shop, lorne, track, photo, finish, open };
}

test('a link to a finished drive shows the drive, and nothing that leads home', async t => {
  const { base, call, stores, bob, id, url, day, shop, lorne, track, photo, finish, open, at } = await finishedTrip(t);
  // Recording really began at another address than the trip's start.
  track([[-37.9, 144.8, '07:41:00'], [-37.801, 144.9, '08:10:00'], [-38.54, 143.97, '10:31:00'], [-38.61, 143.95, '11:00:00'], [-38.75, 143.67, '12:05:00'], [-37.9, 144.8, '19:47:00']]);
  const seaside = await photo(10, { latitude: -38.5434, longitude: 143.9721 }), nearHome = await photo(50, { latitude: -37.8211, longitude: 144.9001 }), atHome = await photo(20, { latitude: -37.8001, longitude: 144.9001 }), atGarage = await photo(30, { latitude: -37.9001, longitude: 144.8001 }), nowhere = await photo(40);
  stores.journalStore.create(id, { dayId: day.id, body: 'Windy at the top', occurredAt: at('10:40:00') });
  stores.costStore.create(id, { category: 'food', amount: 46.4, dayId: day.id, stopId: lorne.id, note: 'Fish' });
  stores.costStore.create(id, { category: 'food', amount: 8, dayId: day.id, stopId: shop.id, note: 'SHOPCOST' });
  stores.costStore.create(id, { category: 'fuel', amount: 90, dayId: day.id, fillUp: { date: '2026-12-12', odometer: 48123, volume: 40, units: 'km:L', full: true } });
  await finish();
  const { path } = (await call('POST', url + '/share-link', bob.cookie, { drive: ['photos', 'notes'] })).body;
  const { html, answers, data } = await open(path);
  for (const secret of ['Private', 'Corner', '-37.8', '144.9,', '144.9}', '-37.9', '144.8', 'Skipped', 'DAYNOTE', 'STOPNOTE', 'BOOKINGREF', 'TOWNID', '07:41', '19:47', '20:41', '08:47', 'SHOPCOST', '46.4', '48123', 'latitude":-38.6,', 'takenAt', 'bob@example.com', id, lorne.id, seaside.id])
    assert.equal(html.includes(secret), false, secret);
  assert.equal(data.finished, true);
  const trip = answers['/api/trips'].trips[0];
  assert.deepEqual([trip.status, trip.startLocation, trip.endLocation, trip.startDate, trip.endDate], ['completed', TOWN, TOWN, '2026-12-12', '2026-12-12']);
  const driven = stores.trackStore.list(id)[0].distanceMetres, rounded = Math.round(driven / 10_000) * 10_000;
  assert.equal(answers['/api/trips/shared/lifecycle'].outcome.distanceMetres, rounded);
  assert.deepEqual(answers['/api/trips/shared/days'].days, [{ id: 'd1', dayNumber: 1, date: '2026-12-12', about: rounded }]);
  assert.deepEqual(answers['/api/trips/shared/days/d1/stops'].stops.map((s: any) => [s.stop.name, s.association.visitedAt]), [['Lorne', '2026-12-12T10:31'], ['Apollo Bay', '2026-12-12T12:05']], 'the clock where the trip was, only at stops it shows');
  const legs = answers['/api/trips/shared/days/d1/route-legs'].routeLegs;
  assert.deepEqual(legs.map((l: any) => l.provider), ['test', 'recorded', 'test'], 'the road that was driven, between the stops only');
  assert.deepEqual([legs[0].geometry, legs[2].geometry], ['ROAD -37.75 -38.54', 'ROAD -38.75 -37.75'], 'from and to the town');
  assert.ok(legs.every((l: any) => l.distanceMetres === undefined && l.durationSeconds === undefined));
  // The recorded road reads back with the page's own decoder, and holds the turn between the stops.
  const window: any = {}; new Function('window', readFileSync(new URL('../../web/polyline.js', import.meta.url), 'utf8'))(window);
  assert.ok(window.decodeTripPolyline(legs[1].geometry).some(([a, b]: number[]) => a === -38.61 && b === 143.95));
  assert.deepEqual(answers['/api/trips/shared/journal'].map((n: any) => [n.body, n.occurredAt, n.dayId]), [['Windy at the top', '2026-12-12T10:40', 'd1']]);
  assert.equal(answers['/api/trips/shared/costs'], undefined, 'costs are off');

  const get = async (at: string) => (await fetch(base + at)).status, token = path.slice(8);
  const nameOf = (photoId: string) => createHash('sha256').update([token, 'photo', photoId].join(' ')).digest('base64url').slice(0, 22);
  const photos = answers['/api/trips/shared/photos'];
  assert.deepEqual(photos.map((p: any) => p.id).sort(), [nameOf(seaside.id), nameOf(nearHome.id)].sort(), 'not the ones taken at home or where recording began, or without a place');
  const shownAs = (list: any[], photoId: string) => list.find(p => p.id === nameOf(photoId));
  assert.deepEqual(shownAs(photos, seaside.id), { id: nameOf(seaside.id), thumbnailByteLength: 1, latitude: -38.54, longitude: 143.97, dayId: 'd1' }, 'to about a kilometre');
  assert.deepEqual(Object.keys(shownAs(photos, nearHome.id)).sort(), ['dayId', 'id', 'thumbnailByteLength'], 'no position within 5 km of home');
  for (const { id: name } of photos) for (const size of ['original', 'thumbnail']) {
    const res = await fetch(`${base}${path}/photos/${name}/${size}`), file = Buffer.from(await res.arrayBuffer()), about = await sharp(file).metadata();
    assert.equal(res.status, 200);
    assert.deepEqual([about.exif, about.format, about.width], [undefined, 'webp', size === 'original' ? 2048 : 640], 'nothing the camera wrote is left in the file');
    assert.equal(file.includes('TESTCAM'), false);
  }
  for (const hidden of [atHome, atGarage, nowhere]) assert.equal(await get(`${path}/photos/${nameOf(hidden.id)}/original`), 404, 'nor by guessing its name');
  for (const wrong of [seaside.id + '/original', photos[0].id, photos[0].id + '/raw', photos[0].id + '/original/x']) assert.equal(await get(`${path}/photos/${wrong}`), 404, wrong);

  // Placed at a stop only because of the time, it may still be from home. Placed by hand, it is shown.
  stores.trackStore.delete(id, stores.trackStore.list(id)[0].id);
  const guess = (await call('GET', url + '/photos', bob.cookie)).body.find((p: any) => p.id === nowhere.id);
  assert.deepEqual([guess.stopId, guess.placementMethod], [lorne.id, 'track']);
  assert.equal(await get(`${path}/photos/${nameOf(nowhere.id)}/original`), 404);
  await call('PATCH', `${url}/photos/${nowhere.id}`, bob.cookie, { latitude: guess.latitude, longitude: guess.longitude, dayId: day.id, stopId: lorne.id });
  assert.equal(await get(`${path}/photos/${nameOf(nowhere.id)}/original`), 200);
  const atStop = shownAs((await open(path)).answers['/api/trips/shared/photos'], nowhere.id), lorneShown = answers['/api/trips/shared/days/d1/stops'].stops[0].stop;
  assert.deepEqual([atStop.stopId, atStop.latitude, atStop.longitude], [lorneShown.id, lorneShown.location.latitude, lorneShown.location.longitude], 'a photo at a stop is where the stop is');

  // Changing what it shows keeps the address.
  assert.deepEqual((await call('GET', url + '/sharing', bob.cookie)).body.linkDrive, ['photos', 'notes']);
  assert.equal((await call('PATCH', url + '/share-link', bob.cookie, { drive: ['costs'] })).status, 204);
  const costs = (await open(path)).answers;
  assert.deepEqual([costs['/api/trips/shared/photos'], costs['/api/trips/shared/journal']], [undefined, undefined]);
  assert.deepEqual(costs['/api/trips/shared/costs'].map((c: any) => [c.amount, c.note, c.stopId, c.fillUp]).sort((a: any, b: any) => a[0] - b[0]), [[8, undefined, undefined, undefined], [46.4, 'Fish', 's1', undefined], [90, undefined, undefined, undefined]]);
  assert.equal(await get(`${path}/photos/${photos[0].id}/original`), 404, 'photos go with the tick');
  for (const wrong of [{}, { drive: 'photos' }, { drive: ['tracks'] }, { drive: ['photos'], showHome: true }, []]) assert.equal((await call('PATCH', url + '/share-link', bob.cookie, wrong)).status, 400, JSON.stringify(wrong));
  assert.equal((await call('POST', url + '/share-link', bob.cookie, { drive: ['photos'], showHome: true })).status, 400, 'a drive never shows home');

  // Reopened, it is a plan again, with home still hidden; turned off, it is gone.
  await call('PATCH', url + '/share-link', bob.cookie, { drive: ['photos', 'notes'] });
  await call('POST', url + '/reopen', bob.cookie, {});
  const reopened = await open(path);
  assert.equal(reopened.data.finished, undefined);
  for (const secret of ['Private', 'Windy', 'visitedAt', '-37.8']) assert.equal(reopened.html.includes(secret), false, secret);
  assert.equal(await get(`${path}/photos/${photos[0].id}/original`), 404);
  await finish();
  assert.equal(await get(`${path}/photos/${photos[0].id}/original`), 200);
  await call('DELETE', url + '/share-link', bob.cookie);
  assert.deepEqual([await get(path), await get(`${path}/photos/${photos[0].id}/original`)], [404, 404]);
});

test('one link can’t keep the server busy with whole photos or the page of a drive', async t => {
  const { url, track, photo, finish, call, bob, open, base } = await finishedTrip(t);
  track([[-38.54, 143.97, '10:31:00'], [-38.75, 143.67, '12:05:00']]);
  await photo(1, { latitude: -38.6, longitude: 143.9 });
  await finish();
  const path = (await call('POST', url + '/share-link', bob.cookie, { drive: ['photos'] })).body.path;
  const name = (await open(path)).answers['/api/trips/shared/photos'][0].id;
  const tally = async (address: string, n: number) => {
    const all = (await Promise.all(Array.from({ length: n }, () => fetch(base + address, { method: 'HEAD' })))).map(r => r.status);
    return [200, 429].map(status => all.filter(s => s === status).length);
  };
  assert.deepEqual(await tally(path, 60), [59, 1], 'opened once above');
  assert.deepEqual(await tally(`${path}/photos/${name}/original`, 121), [120, 1]);
  assert.deepEqual(await tally(`${path}/photos/${name}/thumbnail`, 121), [121, 0], 'the small ones cost nothing');
});

test('a link made for the plan never turns into the finished drive, and the recorded road is left out where it passes home', async t => {
  const { call, bob, cat, url, track, photo, finish, open, at, stores, id } = await finishedTrip(t);
  // Home for lunch between the two stops.
  track([[-37.8, 144.9, '08:00:00'], [-38.54, 143.97, '10:31:00'], [-37.83, 144.9, '11:15:00'], [-38.75, 143.67, '12:05:00'], [-37.8, 144.9, '19:47:00']]);
  await photo(10); stores.journalStore.create(id, { body: 'DIARY', occurredAt: at('10:40:00') });
  const plan = (await call('POST', url + '/share-link', bob.cookie, {})).body.path, coDriver = (await call('POST', url + '/codriver-link', bob.cookie, {})).body.path;
  await finish();
  for (const path of [plan, coDriver]) {
    const { html, data } = await open(path);
    assert.equal(data.finished, undefined);
    for (const secret of ['DIARY', '/photos"', '/journal"']) assert.equal(html.includes(secret), false, secret);
  }
  assert.equal((await call('PATCH', url + '/share-link', bob.cookie, { drive: ['photos'] })).status, 404, 'it can’t be changed into one either');
  assert.equal((await call('POST', url + '/codriver-link', bob.cookie, { drive: [] })).status, 400);
  assert.equal((await call('POST', url + '/share-link', cat.cookie, { drive: [] })).status, 404, 'someone who can’t see the trip');
  const drive = await open((await call('POST', url + '/share-link', bob.cookie, { drive: [] })).body.path);
  assert.deepEqual(drive.answers['/api/trips/shared/days/d1/route-legs'].routeLegs.map((l: any) => l.provider), ['test', 'test', 'test'], 'the planned road instead');
  assert.equal(drive.html.includes('-37.83'), false);
  assert.equal(drive.answers['/api/trips/shared/photos'], undefined);
});

test('an active link is shown again to whoever manages sharing, and to nobody else', async t => {
  const { path, store, call, makeTrip, bob, cat } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast'), url = '/api/trips/' + id, sharing = async (cookie: string) => (await call('GET', url + '/sharing', cookie)).body;
  await call('PUT', url + '/sharing', bob.cookie, { shares: [{ userId: cat.id, access: 'edit' }] });
  const made = (await call('POST', url + '/share-link', bob.cookie, { expiresInDays: 7 })).body;
  assert.equal((await sharing(bob.cookie)).linkPath, made.path);
  const cats = await sharing(cat.cookie);
  assert.equal(cats.link, true);
  assert.equal(cats.linkPath, undefined);
  const token = made.path.slice(8), copy = path + '.backup';
  assert.equal(JSON.stringify([...store.listTripSharing().values()]).includes(token), false, 'stored sealed');
  backupTripDatabase(path, copy);
  const db = new DatabaseSync(copy, { readOnly: true });
  assert.equal(db.prepare('SELECT share_link_sealed AS s FROM trips').get()!.s, null, 'and not in backups');
  db.close();
  await call('DELETE', url + '/share-link', bob.cookie);
  assert.equal((await sharing(bob.cookie)).linkPath, undefined);
  const coDriver = (await call('POST', url + '/codriver-link', bob.cookie, {})).body;
  assert.equal((await sharing(bob.cookie)).coDriver.linkPath, coDriver.path);
  assert.deepEqual((await sharing(cat.cookie)).coDriver, { link: true });
  assert.equal((await sharing(bob.cookie)).link, false, 'the two links are apart');
  rmSync(copy); backupTripDatabase(path, copy);
  const again = new DatabaseSync(copy, { readOnly: true });
  assert.equal(again.prepare('SELECT codriver_link_sealed AS s FROM trips').get()!.s, null);
  again.close();
  store.setShareLinkHash(id, 'a'.repeat(64));
  const old = await sharing(bob.cookie);
  assert.deepEqual([old.link, old.linkPath], [true, undefined], 'a link from before addresses were kept');
});

test('people are shown by their display name, and nobody can pass for someone else', async t => {
  const { store, call, makeTrip, bob, cat, person } = await setup(t);
  const id = await makeTrip(bob.cookie, 'Coast');
  const names = async () => (await call('GET', `/api/trips/${id}/sharing`, bob.cookie)).body.people.map((p: { name: string }) => p.name).sort();
  assert.deepEqual(await names(), ['Cat', 'ada@example.com', 'eve@example.com']);
  person('mal@example.com', 'member', ' cat ');
  assert.deepEqual(await names(), ['ada@example.com', 'cat@example.com', 'eve@example.com', 'mal@example.com'], 'the same display name twice: sign-in names');
  store.updateUser(cat.id, { displayName: 'eve@example.com' });
  assert.ok((await names()).includes('cat@example.com'), 'someone else’s sign-in name isn’t taken as a display name');
});
