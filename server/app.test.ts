import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { createHandler } from './app.ts';

const server = createServer(createHandler());
let origin = '';
before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.');
  origin = `http://127.0.0.1:${address.port}`;
});
after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

test('serves the map-first trip application', async () => {
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/html/);
  const html = await response.text();
  assert.match(html, /id="map"/);
  assert.match(html, /\/app\.js/);
  assert.match(html, /\/styles\.css/);
  assert.match(html, /\/polyline\.js/);
  assert.match(html, /\/admin-panels\.js/);
  assert.match(html, /\/admin-panels\.css/);
});

test('serves browser assets with their content types', async () => {
  const script = await fetch(origin + '/app.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') || '', /javascript/);
  assert.match(await script.text(), /\/api\/trips/);
  const polyline = await fetch(origin + '/polyline.js');
  assert.equal(polyline.status, 200);
  assert.match(polyline.headers.get('content-type') || '', /javascript/);
  assert.match(await polyline.text(), /decodeTripPolyline/);
  const icon = await fetch(origin + '/favicon.svg');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  for (const page of ['/journal?car=1', '/journal/k7m2x9qd', '/journal/k7m2x9qd/plan', '/journal/k7m2x9qd/map', '/trips/k7m2x9qd', '/trips/k7m2x9qd/drive', '/settings', '/admin', '/admin/ai']) {
    const response = await fetch(origin + page);
    assert.equal(response.status, 200, page); assert.match(await response.text(), /<script defer src="\/app\.js/, page);
  }
  for (const other of ['/trips', '/trips/a/b/c', '/settings/x', '/admin/a/b', '/nope']) assert.equal((await fetch(origin + other)).status, 404, other);
  const styles = await fetch(origin + '/styles.css');
  assert.equal(styles.status, 200);
  assert.match(styles.headers.get('content-type') || '', /text\/css/);
  const adminPanels = await fetch(origin + '/admin-panels.js');
  assert.equal(adminPanels.status, 200);
  assert.match(adminPanels.headers.get('content-type') || '', /javascript/);
  const phoneStyles = await fetch(origin + '/phone.css');
  assert.equal(phoneStyles.status, 200);
  assert.match(phoneStyles.headers.get('content-type') || '', /text\/css/);
  const adminStyles = await fetch(origin + '/admin-panels.css');
  assert.equal(adminStyles.status, 200);
  assert.match(adminStyles.headers.get('content-type') || '', /text\/css/);  const worker = await fetch(origin + '/sw.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type') || '', /javascript/);
  assert.equal(worker.headers.get('cache-control'), 'no-cache', 'a new worker is picked up at once');
  assert.equal(adminPanels.headers.get('cache-control'), 'no-cache', 'an updated server never runs with last version\'s scripts');
});

test('keeps the health endpoint independent of the web app', async () => {
  const response = await fetch(origin + '/healthz');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'ok');
});

test('the page asks for each local script and stylesheet by its contents, so an old cached copy is never run with it', async () => {
  const html = await (await fetch(origin)).text();
  for (const path of ['/app.js', '/polyline.js', '/hours.js', '/styles.css', '/phone.css', '/admin-panels.js', '/admin-panels.css']) {
    const asset = Buffer.from(await (await fetch(origin + path)).arrayBuffer());
    const version = createHash('sha256').update(asset).digest('hex').slice(0, 12);
    assert.ok(html.includes(`"${path}?v=${version}"`), path);
    const kept = await fetch(`${origin}${path}?v=${version}`);
    assert.equal(kept.status, 200);
    assert.equal(kept.headers.get('cache-control'), 'public, max-age=31536000, immutable', 'a file asked for by its version is not fetched again on the next visit');
    assert.equal((await fetch(`${origin}${path}?v=000000000000`)).headers.get('cache-control'), 'no-cache', 'another version’s address never keeps this one');
  }
  assert.doesNotMatch(html, /(?:src|href)="\/[^"?]+\.(?:js|css)"/);
});

test('says which optional parts are on, so the page can leave out their buttons', async t => {
  let options: Parameters<typeof createHandler>[0] = {};
  const server = createServer((req, res) => createHandler(options)(req, res)).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const features = async () => ((await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/releases`)).json()) as { features: unknown }).features;
  assert.deepEqual(await features(), { ai: false, garage: false, photos: false, google: false });
  options = { providers: { itinerary: {} }, garageAdmin: { status: () => ({ enabled: true }) } } as unknown as typeof options;
  assert.deepEqual(await features(), { ai: false, garage: true, photos: false, google: false }, 'AI ideas need places too');
  options = { providers: { itinerary: {}, places: {}, photos: {} } } as unknown as typeof options;
  assert.deepEqual(await features(), { ai: true, garage: false, photos: true, google: false });
});

test('a request that fails unexpectedly is logged, without its address', async t => {
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args); });
  const failing = createServer(createHandler({ tripStore: { tripIdForShareLink() { throw new Error('disk problem'); } } as never })).listen(0);
  await new Promise(resolve => failing.once('listening', resolve));
  t.after(() => failing.close());
  const token = 'a'.repeat(43);
  assert.equal((await fetch(`http://127.0.0.1:${(failing.address() as { port: number }).port}/shared/${token}`)).status, 500);
  assert.match(String(logged[0]), /disk problem/);
  assert.doesNotMatch(String(logged[0]), new RegExp(token));
});
