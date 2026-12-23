import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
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

test('the browser gets the Google key only while the feature is on, and admin views never show it', async t => {
  const { settings, origin } = await start(t), key = fakeKey();
  const ask = async () => { const r = await fetch(origin + '/api/google-maps'); return { status: r.status, body: await r.json() as Record<string, unknown> }; };
  assert.equal((await ask()).status, 503);
  settings.save({ GOOGLE_MAPS_API_KEY: key });
  assert.deepEqual(await ask(), { status: 200, body: { key } });
  assert.doesNotMatch(JSON.stringify(settings.views()), new RegExp(key));
  assert.equal(((await (await fetch(origin + '/api/releases')).json()) as { features: { google: boolean } }).features.google, true);
  assert.equal((await fetch(origin + '/api/google-maps', { method: 'POST' })).status, 405);
  settings.save({ GOOGLE_MAPS_DISABLE: 'true' });
  assert.equal((await ask()).status, 503);
});

test('the Google key needs a sign-in', async t => {
  const { settings, origin } = await start(t, true);
  settings.save({ GOOGLE_MAPS_API_KEY: fakeKey() });
  const answer = await fetch(origin + '/api/google-maps');
  assert.equal(answer.status, 401);
  assert.doesNotMatch(await answer.text(), /"key"/);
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
