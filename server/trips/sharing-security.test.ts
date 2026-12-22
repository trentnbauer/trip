// The security review of people, sharing and imports (plan.md, Phase 5) as tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openActivityLogStore } from '../activity-log.ts';
import { createHandler } from '../app.ts';
import { Auth } from '../auth.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openTripCostStore } from './costs.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { openJournalStore } from './journal-store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { openTripStore } from './store.ts';
import { openTripTrackStore } from './track-store.ts';

const HOME = { label: '1 Private Street', latitude: -37.8, longitude: 144.9 };
const PREFS = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
const GPX = '<gpx><trk><trkseg><trkpt lat="0" lon="0"></trkpt><trkpt lat="0.01" lon="0.01"></trkpt></trkseg></trk></gpx>';

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-sharing-')), path = join(dir, 'trips.sqlite');
  const store = openTripStore(path);
  const stores = { journalStore: openJournalStore(path), costStore: openTripCostStore(path), completionStore: openTripCompletionStore(path), photoStore: openTripPhotoStore(path), trackStore: openTripTrackStore(path), garageVehicleStore: openTripGarageVehicleStore(path), activityLog: openActivityLogStore(path) };
  const quiet = console.log; console.log = () => {};
  const auth = new Auth({ store });
  console.log = quiet;
  const server = createServer(createHandler({ tripStore: store, auth, ...stores })).listen(0, '127.0.0.1');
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
  return { store, call, person, makeTrip, log: () => stores.activityLog.list(), ...people };
}

// Every route below /api/trips/:id, by its first word.
const ROUTES = ['', 'duplicate', 'days', 'days/x', 'days/x/schedule', 'days/x/stops', 'days/x/stops/x', 'days/x/stops/x/visited', 'days/x/route-legs', 'days/x/route-legs/refresh', 'revisions', 'revisions/x',
  'fuel-estimate', 'progress', 'checklist', 'checklist/x', 'costs', 'costs/x', 'journal', 'journal/x', 'journal/timeline', 'journal/export.html', 'lifecycle', 'start', 'complete', 'reopen',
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
  assert.match(hidden, /origin=-38\.540000/, 'the map starts at the first stop shown');
  const shown = await open({ showHome: true });
  for (const text of ['Private Street', 'Corner shop', '-37.800000']) assert.ok(shown.includes(text), text);
  assert.equal((await call('POST', url + '/share-link', bob.cookie, { showHome: 'yes' })).status, 400);
  assert.equal((await open({})).includes('Private Street'), false, 'a new link starts hidden again');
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
