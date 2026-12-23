import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { GooglePlaces } from './google-maps.ts';
import { openSavedChecks } from './providers/saved-checks.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { openTripStore } from './trips/store.ts';

const fakeKey = () => ['test', 'value', String(Date.now())].join('-'); // built at run time: GitGuardian

async function start(t: TestContext, signIn = false) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-google-')), store = openTripStore(join(dir, 'trips.sqlite'));
  const settings = new SettingsService(store, {}, createSecretBox({ APP_SECRET_KEY: 'k'.repeat(40) }, dir));
  const server = createServer(createHandler({ tripStore: store, settings, ...(signIn ? { auth: new Auth({ store }) } : {}) })).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { settings, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const rock = { name: 'Rock', latitude: -37.1, longitude: 144.2 };
const send = async (origin: string, method: string, body: unknown) => {
  const answer = await fetch(origin + '/api/google-maps', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: answer.status, body: await answer.json() as Record<string, unknown> };
};

test('the browser gets the Google key only while the feature is on, and admin views never show it', async t => {
  const { settings, origin } = await start(t), key = fakeKey();
  assert.equal((await send(origin, 'POST', rock)).status, 503);
  settings.save({ GOOGLE_MAPS_API_KEY: key });
  assert.deepEqual(await send(origin, 'POST', rock), { status: 200, body: { key } });
  assert.doesNotMatch(JSON.stringify(settings.views()), new RegExp(key));
  assert.equal(((await (await fetch(origin + '/api/releases')).json()) as { features: { google: boolean } }).features.google, true);
  assert.equal((await fetch(origin + '/api/google-maps', { method: 'DELETE' })).status, 405);
  settings.save({ GOOGLE_MAPS_DISABLE: 'true' });
  assert.equal((await send(origin, 'POST', rock)).status, 503);
});

test('a place is searched for once, and every request to Google is counted', async t => {
  const { settings, origin } = await start(t), used = async () => ((await (await fetch(origin + '/api/google-maps')).json()) as { used: number }).used;
  settings.save({ GOOGLE_MAPS_API_KEY: fakeKey() });
  assert.equal((await send(origin, 'POST', rock)).body.placeId, undefined);
  await send(origin, 'PUT', { ...rock, placeId: 'ChIJ_rock-1' });
  assert.equal(await used(), 2, 'the search, then the card');
  assert.equal((await send(origin, 'POST', { ...rock, name: ' rock' })).body.placeId, 'ChIJ_rock-1');
  assert.equal(await used(), 3, 'only the card');
  assert.equal((await send(origin, 'POST', { ...rock, again: true })).body.placeId, undefined);
  await send(origin, 'PUT', { ...rock, placeId: null });
  assert.equal((await send(origin, 'POST', rock)).body.placeId, null);
  assert.equal(await used(), 4, 'a place Google doesn\'t have costs nothing the next time');
  for (const bad of [null, [], {}, { ...rock, name: '' }, { ...rock, latitude: 91 }, { ...rock, longitude: '1' }]) assert.equal((await send(origin, 'POST', bad)).status, 400);
  for (const placeId of [undefined, '', '<b>', 5]) assert.equal((await send(origin, 'PUT', { ...rock, placeId })).status, 400);
  assert.equal(await used(), 4, 'refused input counts nothing');
});

test('Trip stops asking Google at the free monthly allowance, until the 1st in Pacific time, also after a restart', t => {
  t.mock.method(console, 'warn', () => {});
  const dir = mkdtempSync(join(tmpdir(), 'trip-google-')), file = join(dir, 'g.sqlite');
  let now = Date.parse('2027-02-01T07:59:00Z'); // still January in California
  let saved = openSavedChecks(file, () => now)!;
  t.after(() => { saved.close(); rmSync(dir, { recursive: true, force: true }); });
  const first = new GooglePlaces(saved, () => now), { limit } = first.usage();
  saved.set('used 2027-01', limit - 1, 86_400_000);
  first.save(rock, 'ChIJrock');
  assert.equal(first.spend(), true);
  assert.equal(first.spend(), false);
  saved.close();
  saved = openSavedChecks(file, () => now)!;
  const second = new GooglePlaces(saved, () => now);
  assert.equal(second.spend(), false);
  now += 120_000;
  assert.equal(second.spend(), true);
  assert.equal(second.usage().used, 1);
  assert.equal(second.find(rock), 'ChIJrock');
});

test('the count goes on when it can\'t be saved', () => {
  const places = new GooglePlaces({ get: () => undefined, set: () => {} });
  places.spend(); places.spend();
  assert.equal(places.usage().used, 2);
});

test('the Google key needs a sign-in', async t => {
  const { settings, origin } = await start(t, true);
  settings.save({ GOOGLE_MAPS_API_KEY: fakeKey() });
  const answer = await send(origin, 'POST', rock);
  assert.equal(answer.status, 401);
  assert.equal(answer.body.key, undefined);
});

test("Google's script can run only in its own page, which only Trip can frame and which holds no key", async t => {
  const { settings, origin } = await start(t), key = fakeKey();
  settings.save({ GOOGLE_MAPS_API_KEY: key });
  const page = await fetch(origin + '/google'), html = await page.text(), policy = page.headers.get('content-security-policy')!;
  const nonce = policy.match(/'nonce-([^']+)'/)![1]!;
  assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.match(policy, /frame-ancestors 'self'/);
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.ok(!html.includes(key));
  assert.notEqual((await fetch(origin + '/google')).headers.get('content-security-policy'), policy, 'a new nonce each time');
  const app = (await fetch(origin + '/')).headers.get('content-security-policy')!;
  assert.doesNotMatch(app, /googleapis\.com\/maps|maps\.googleapis|unsafe-eval|strict-dynamic/);
  assert.match(app, /frame-ancestors 'none'/);
});
