// The security review of people, sharing and imports (plan.md, Phase 5) as tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { openActivityLogStore } from '../activity-log.ts';
import { createHandler } from '../app.ts';
import { Auth } from '../auth.ts';
import { createSecretBox } from '../settings.ts';
import { backupTripDatabase } from './backup.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openTripCostStore } from './costs.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { openJournalStore } from './journal-store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';

const HOME = { label: '1 Private Street', latitude: -37.8, longitude: 144.9 };
const PREFS = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
/** What the page of a read-only link holds. */
const sharedData = (html: string) => JSON.parse(/id="shared-trip">(.*?)<\/script>/.exec(html)![1]);
const GPX = '<gpx><trk><trkseg><trkpt lat="0" lon="0"></trkpt><trkpt lat="0.01" lon="0.01"></trkpt></trkseg></trk></gpx>';

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-sharing-')), path = join(dir, 'trips.sqlite');
  const store = openTripStore(path);
  const stores = { journalStore: openJournalStore(path), costStore: openTripCostStore(path), completionStore: openTripCompletionStore(path), photoStore: openTripPhotoStore(path), trackStore: openTripTrackStore(path), garageVehicleStore: openTripGarageVehicleStore(path), activityLog: openActivityLogStore(path) };
  const quiet = console.log, warn = console.warn; console.log = console.warn = () => {};
  const auth = new Auth({ store });
  const server = createServer(createHandler({ tripStore: store, auth, secretBox: createSecretBox({}, dir), ...stores })).listen(0, '127.0.0.1');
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
  return { path, store, base, call, person, makeTrip, log: () => stores.activityLog.list(), ...people };
}

// Every route below /api/trips/:id, by its first word.
const ROUTES = ['', 'duplicate', 'days', 'days/x', 'days/x/schedule', 'days/x/stops', 'days/x/stops/x', 'days/x/stops/x/visited', 'stops', 'days/x/route-legs', 'days/x/route-legs/refresh', 'revisions', 'revisions/x',
  'fuel-estimate', 'road-alerts', 'progress', 'ideas', 'checklist', 'checklist/x', 'costs', 'costs/x', 'journal', 'journal/x', 'journal/timeline', 'journal/export.html', 'lifecycle', 'start', 'complete', 'reopen',
  'photos', 'photos/x', 'photos/x/original', 'photos/x/thumbnail', 'track', 'track/x', 'track/x/original', 'garage-vehicle', 'garage-vehicle/fuel-summary', 'garage-checklist', 'garage-return',
  'exports/google-maps.csv', 'exports/itinerary.kml', 'exports/itinerary.kmz', 'exports/itinerary.gpx', 'exports/itinerary.json', 'exports/itinerary.ics', 'suggest-itinerary', 'apply-suggestion', 'sharing', 'share-link', 'not-a-route'];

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
