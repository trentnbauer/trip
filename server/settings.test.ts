import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHandler } from './app.ts';
import { openActivityLogStore } from './activity-log.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { openTripStore } from './trips/store.ts';
import { backupTripDatabase } from './trips/backup.ts';

// Built at run time so nothing credential-shaped sits in the source (GitGuardian).
const fakeKey = () => ['test', 'value', String(Date.now())].join('-');
const boxKey = () => 'k'.repeat(40);

function setup(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-settings-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const service = new SettingsService(store, env, createSecretBox({ APP_SECRET_KEY: boxKey() }, dir));
  return { dir, store, service, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('saved settings build providers live, and the environment wins and is locked', () => {
  const { service, done } = setup({ OSRM_BASE_URL: 'https://router.example.org' });
  try {
    assert.ok(service.providers.routing);
    assert.equal(service.providers.geocoding, undefined);
    service.save({ PROVIDER_USER_AGENT: 'trip-test', NOMINATIM_BASE_URL: 'https://geo.example.org' });
    assert.ok(service.providers.geocoding);
    const osrm = service.views().find(v => v.key === 'OSRM_BASE_URL')!;
    assert.deepEqual([osrm.source, osrm.locked], ['env', true]);
    assert.throws(() => service.save({ OSRM_BASE_URL: 'https://other.example.org' }), /environment/);
    service.save({ NOMINATIM_BASE_URL: null });
    assert.equal(service.providers.geocoding, undefined);
  } finally { done(); }
});

test('a half-filled service stays off with a reason and leaves the others on', () => {
  const { service, done } = setup({ OSRM_BASE_URL: 'https://router.example.org' });
  try {
    service.save({ NOMINATIM_BASE_URL: 'https://geo.example.org', AI_BASE_URL: 'https://ai.example.org/v1' });
    assert.equal(service.providers.geocoding, undefined);
    assert.equal(service.providers.itinerary, undefined);
    assert.ok(service.providers.routing);
    assert.equal(service.problems.length, 2);
    service.save({ PROVIDER_USER_AGENT: 'trip-test', AI_MODEL: 'm' });
    assert.ok(service.providers.geocoding && service.providers.itinerary);
    assert.deepEqual(service.problems, []);
  } finally { done(); }
});

test('invalid settings are refused and leave the saved state unchanged', () => {
  const { service, store, done } = setup();
  try {
    assert.throws(() => service.save({ NOMINATIM_BASE_URL: 'javascript:alert(1)' }), /http or https/);
    assert.throws(() => service.save({ NOT_A_SETTING: 'x' }), /Unknown setting/);
    assert.throws(() => service.save({ AI_MODEL: 5 }), /must be text/);
    assert.deepEqual(store.listAppSettings(), {});
  } finally { done(); }
});

test('the AI key is stored sealed, never returned, and dropped when the AI address changes', () => {
  const { service, store, done } = setup();
  try {
    const secret = fakeKey();
    service.save({ AI_BASE_URL: 'https://ai.example.org/v1', AI_MODEL: 'model-a', AI_API_KEY: secret });
    assert.ok(service.providers.itinerary);
    assert.ok(!JSON.stringify(store.listAppSettings()).includes(secret));
    const view = service.views().find(v => v.key === 'AI_API_KEY')!;
    assert.deepEqual([view.set, 'value' in view], [true, false]);
    service.save({ AI_MODEL: 'model-b' });
    assert.equal(service.views().find(v => v.key === 'AI_API_KEY')!.set, true);
    // The backup's key goes with the backup's address, and half a backup leaves the first service on.
    const other = fakeKey();
    service.save({ AI_BACKUP_BASE_URL: 'https://backup.example.org/v1', AI_BACKUP_API_KEY: other });
    assert.ok(service.providers.itinerary);
    assert.ok(!JSON.stringify([store.listAppSettings(), service.views()]).includes(other));
    // Asked only when the first doesn't answer, until the admin says always.
    service.save({ AI_BACKUP_MODEL: 'model-c' });
    assert.equal(service.providers.itinerary!.asksAtOnce, 1);
    service.save({ AI_BACKUP_MODE: 'always' });
    assert.equal(service.providers.itinerary!.asksAtOnce, 2);
    // Any number of them, each with its own key, and half of one leaves the rest on.
    const third = fakeKey();
    service.save({ AI_4_BASE_URL: 'https://fourth.example.org/v1', AI_4_MODEL: 'model-d', AI_4_API_KEY: third, AI_4_MODE: 'always', AI_5_MODEL: 'model-e', AI_5_MODE: 'always' });
    assert.equal(service.providers.itinerary!.asksAtOnce, 3);
    assert.ok(!JSON.stringify([store.listAppSettings(), service.views()]).includes(third));
    service.save({ AI_4_BASE_URL: 'https://moved.example.org/v1' });
    assert.equal(service.views().find(v => v.key === 'AI_4_API_KEY')!.set, false);
    assert.throws(() => service.save({ AI_BACKUP_MODE: 'sometimes' }), /must be one of: backup, always/);
    service.save({ AI_BACKUP_BASE_URL: 'https://elsewhere.example.org/v1' });
    assert.deepEqual(['AI_BACKUP_API_KEY', 'AI_API_KEY'].map(key => service.views().find(v => v.key === key)!.set), [false, true]);
    service.save({ AI_BASE_URL: 'https://elsewhere.example.org/v1' });
    assert.equal(service.views().find(v => v.key === 'AI_API_KEY')!.set, false);
  } finally { done(); }
});

test('a secret sealed with another key reads as unreadable, not as a value', () => {
  const { dir, store, service, done } = setup();
  try {
    service.save({ AI_BASE_URL: 'https://ai.example.org/v1', AI_MODEL: 'm', AI_API_KEY: fakeKey() });
    const other = new SettingsService(store, {}, createSecretBox({ APP_SECRET_KEY: 'z'.repeat(40) }, dir));
    const view = other.views().find(v => v.key === 'AI_API_KEY')!;
    assert.deepEqual([view.set, view.unreadable], [false, true]);
  } finally { done(); }
});

test('backups leave secrets and sessions out', () => {
  const { dir, service, store, done } = setup();
  try {
    service.save({ AI_BASE_URL: 'https://ai.example.org/v1', AI_MODEL: 'm', AI_API_KEY: fakeKey(), GARAGE_BASE_URL: 'https://garage.example.org', GARAGE_API_KEY: fakeKey() });
    const user = store.createUser({ name: 'Ada', role: 'admin' });
    store.createSession('a'.repeat(64), user.id, new Date(Date.now() + 864e5).toISOString());
    const copy = backupTripDatabase(join(dir, 'trips.sqlite'), join(dir, 'backup.sqlite'));
    const db = new DatabaseSync(copy);
    const keys = (db.prepare('SELECT key FROM app_settings').all() as Array<{ key: string }>).map(r => r.key);
    const sessions = (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
    const users = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    db.close();
    assert.deepEqual(keys.sort(), ['AI_BASE_URL', 'AI_MODEL', 'GARAGE_BASE_URL']);
    assert.deepEqual([sessions, users], [0, 1], 'sessions are left out; accounts are kept');
  } finally { done(); }
});

test('admin API reads and writes settings and validates bodies', async () => {
  const { service, store, dir, done } = setup();
  const activityLog = openActivityLogStore(join(dir, 'trips.sqlite'));
  const server = createServer(createHandler({ tripStore: store, providers: service.providers, settings: service, activityLog })).listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/settings`;
    const patch = (body: unknown) => fetch(base, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await patch({ values: [] })).status, 400);
    assert.equal((await patch({ values: {}, extra: 1 })).status, 400);
    const bad = await patch({ values: { OSRM_BASE_URL: 'ftp://x' } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /http or https/);
    const ok = await patch({ values: { OSRM_BASE_URL: 'https://router.example.org' } });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.providers.routing, true);
    assert.equal(activityLog.list()[0].type, 'settings_changed');
    assert.deepEqual(activityLog.list()[0].metadata?.keys, ['OSRM_BASE_URL']);
    assert.equal((await fetch(base.replace('settings', 'settings/AI_MODEL/test'), { method: 'POST' })).status, 400);
  } finally { server.close(); activityLog.close(); done(); }
});

test('Cloudflare tunnel secrets are encrypted and environment settings take precedence', () => {
  const { service, store, done } = setup({ TUNNEL_ENABLED: 'true' });
  try {
    const apiToken = fakeKey(), runToken = fakeKey();
    service.save({ CLOUDFLARE_API_TOKEN: apiToken, TUNNEL_TOKEN: runToken, CLOUDFLARE_ACCOUNT_ID: 'account-123', APP_HOSTNAME: 'trip.example.com', ACCESS_ALLOW: 'users' });
    const saved = store.listAppSettings();
    assert.ok(!JSON.stringify(saved).includes(apiToken));
    assert.ok(!JSON.stringify(saved).includes(runToken));
    assert.equal(service.effective().CLOUDFLARE_API_TOKEN, apiToken);
    assert.equal(service.effective().TUNNEL_TOKEN, runToken);
    assert.equal(service.views().find(v => v.key === 'CLOUDFLARE_API_TOKEN')?.set, true);
    assert.equal(service.views().find(v => v.key === 'TUNNEL_ENABLED')?.locked, true);
    assert.throws(() => service.save({ TUNNEL_ENABLED: 'false' }), /environment/);
    assert.throws(() => service.save({ APP_HOSTNAME: 'http://localhost:3000' }), /public hostname/);
  } finally { done(); }
});


test('Garage API key is encrypted, write-only, and cleared when its address changes', () => {
  const { service, store, done } = setup();
  try {
    const key = fakeKey();
    service.save({ GARAGE_BASE_URL: 'https://garage.example.org', GARAGE_API_KEY: key });
    assert.ok(!JSON.stringify(store.listAppSettings()).includes(key));
    const view = service.views().find(v => v.key === 'GARAGE_API_KEY')!;
    assert.deepEqual([view.set, 'value' in view], [true, false]);
    assert.equal(service.views().find(v => v.key === 'GARAGE_BASE_URL')?.value, 'https://garage.example.org');
    service.save({ GARAGE_BASE_URL: 'https://other-garage.example.org' });
    assert.equal(service.views().find(v => v.key === 'GARAGE_API_KEY')!.set, false);
  } finally { done(); }
});

test('map settings take several servers, each checked, saved in order and each tested', async () => {
  const { service, done } = setup();
  try {
    service.save({ OSRM_BASE_URL: ' https://one.example.org\nhttps://two.example.org , https://three.example.org ' });
    assert.equal(service.effective().OSRM_BASE_URL, 'https://one.example.org,https://two.example.org,https://three.example.org');
    assert.ok(service.providers.routing);
    assert.throws(() => service.save({ OSRM_BASE_URL: 'https://ok.example.org, ftp://bad.example.org' }), /http or https/);
    assert.throws(() => service.save({ OVERPASS_ENDPOINT: Array.from({ length: 6 }, (_, i) => `https://s${i}.example.org`).join(',') }), /up to 5/);
    assert.equal(service.effective().OSRM_BASE_URL, 'https://one.example.org,https://two.example.org,https://three.example.org');
    // Two local servers: one answering, one not listening.
    const up = createServer((_req, res) => res.writeHead(204).end()).listen(0, '127.0.0.1');
    await new Promise<void>(r => up.once('listening', r));
    const port = (up.address() as { port: number }).port;
    try {
      service.save({ OSRM_BASE_URL: `http://127.0.0.1:${port},http://127.0.0.1:1` });
      const result = await service.test('OSRM_BASE_URL');
      assert.equal(result.ok, true);
      assert.deepEqual(result.servers?.map(s => s.ok), [true, false]);
      // A port just freed, as fetch itself won't ask port 1.
      await new Promise(r => up.close(r));
      service.save({ OSRM_BASE_URL: `http://127.0.0.1:${port}` });
      assert.match((await service.test('OSRM_BASE_URL')).error!, /refused the connection/, 'a refusal is told apart from a wrong address');
      service.save({ OSRM_BASE_URL: 'http://nowhere.invalid' });
      assert.match((await service.test('OSRM_BASE_URL')).error!, /No server was found/);
    } finally { up.close(); }
  } finally { done(); }
});

test('Test asks each map service a real question, so a working server answers 200', async () => {
  const { service, done } = setup();
  const asked: string[] = [];
  const up = createServer((req, res) => { asked.push(req.url ?? ''); res.writeHead(200).end('{}'); }).listen(0, '127.0.0.1');
  await new Promise<void>(r => up.once('listening', r));
  const base = 'http://127.0.0.1:' + (up.address() as { port: number }).port;
  try {
    service.save({ WEATHER_BASE_URL: base, NOMINATIM_BASE_URL: base, OSRM_BASE_URL: base, OVERPASS_ENDPOINT: base + '/api/interpreter', PROVIDER_USER_AGENT: 'trip test' });
    for (const key of ['WEATHER_BASE_URL', 'NOMINATIM_BASE_URL', 'OSRM_BASE_URL', 'OVERPASS_ENDPOINT']) assert.equal((await service.test(key)).status, 200, key);
    assert.deepEqual(asked, ['/v1/forecast?latitude=0&longitude=0&current=temperature_2m', '/status?format=json', '/nearest/v1/driving/1,1', '/route/v1/driving/1,1;1.01,1.01?overview=false&exclude=toll', '/api/interpreter?data=%5Bout%3Ajson%5D%3Bout%3B']);
  } finally { up.close(); done(); }
});

test('a saved address cannot point at a cloud metadata service or at Trip itself', () => {
  const { service, done } = setup();
  try {
    for (const url of ['http://169.254.169.254/latest', 'http://[fd00:ec2::254]/', 'http://metadata.google.internal/', 'http://100.100.100.200/', 'http://[::ffff:169.254.169.254]/', 'http://metadata.google.internal./'])
      assert.throws(() => service.save({ OSRM_BASE_URL: url }), /metadata/, url);
    assert.throws(() => service.save({ AI_BASE_URL: 'http://127.0.0.1:' + (process.env.PORT || 3000) + '/v1' }), /Trip itself/);
    assert.throws(() => service.save({ GARAGE_BASE_URL: 'http://localhost:' + (process.env.PORT || 3000) }), /Trip itself/);
    for (const host of ['[::ffff:127.0.0.1]', 'localhost.']) assert.throws(() => service.save({ GARAGE_BASE_URL: 'http://' + host + ':' + (process.env.PORT || 3000) }), /Trip itself/, host);
    service.save({ OSRM_BASE_URL: 'http://osrm:5000', AI_BASE_URL: 'http://127.0.0.1:11434/v1' });
  } finally { done(); }
});

test('security and backup settings saved in the app are checked before they are kept', () => {
  const { service: settings, done } = setup();
  try {
  for (const [key, bad] of [['TURNSTILE_FAILURE_ACTION', 'maybe'], ['CROWDSEC_FAILURE_ACTION', 'block'], ['RATE_LIMIT_PER_MINUTE', '-1'], ['BACKUP_INTERVAL_HOURS', '0'],
    ['BACKUP_RETENTION_DAYS', '1.5'], ['BACKUP_RUN_ON_START', 'yes'], ['CROWDSEC_TRUSTED_PROXIES', '10.0.0.0/8']]) {
    assert.throws(() => settings.save({ [key]: bad }), RangeError, key);
  }
  settings.save({ TURNSTILE_FAILURE_ACTION: 'block', RATE_LIMIT_PER_MINUTE: '0', BACKUP_INTERVAL_HOURS: '6', CROWDSEC_TRUSTED_PROXIES: '172.18.0.2, ::1' });
  assert.equal(settings.effective().RATE_LIMIT_PER_MINUTE, '0');
  assert.equal(settings.effective().BACKUP_INTERVAL_HOURS, '6');
  } finally { done(); }
});

test('a key saved before any address is kept when the first address is filled in', () => {
  const { service, done } = setup();
  try {
    const key = () => service.views().find(v => v.key === 'AI_API_KEY')!.set;
    service.save({ AI_API_KEY: fakeKey() });
    assert.match(service.problems.join(), /AI_BASE_URL and AI_MODEL/);
    service.save({ AI_BASE_URL: 'https://api.openai.com/v1', AI_MODEL: 'gpt-4o-mini' });
    assert.equal(key(), true);
    assert.deepEqual(service.problems, []);
    service.save({ AI_BASE_URL: 'https://other.example.org/v1' });
    assert.equal(key(), false, 'a new address still needs the key again');
  } finally { done(); }
});

test('Test says whether each routing server can avoid toll roads', async () => {
  const { service, done } = setup();
  // One server leaves tolls out; the other refuses, as the public OSRM servers do.
  const router = (tolls: boolean) => createServer((req, res) => {
    if (!tolls && !req.url?.startsWith('/routed-car/')) res.writeHead(404).end();
    else if (req.url?.includes('exclude=toll') && !tolls) res.writeHead(400, { 'content-type': 'application/json' }).end('{"code":"InvalidValue","message":"Exclude flag combination is not supported."}');
    else res.writeHead(200, { 'content-type': 'application/json' }).end('{"code":"Ok"}');
  }).listen(0, '127.0.0.1');
  const [yes, no] = [router(true), router(false)];
  await Promise.all([yes, no].map(s => new Promise<void>(r => s.listening ? r() : s.once('listening', r))));
  const url = (s: typeof yes) => 'http://127.0.0.1:' + (s.address() as { port: number }).port;
  try {
    service.save({ OSRM_BASE_URL: url(yes) + ',' + url(no) + '/routed-car' });
    const result = await service.test('OSRM_BASE_URL');
    assert.deepEqual(result.servers?.map(s => s.tolls), [true, false]);
  } finally { yes.close(); no.close(); done(); }
});

test('Test says whether each Valhalla server can avoid unpaved roads and tolls', async () => {
  const { service, done } = setup();
  // A current server that allows strict exclusions, one that doesn't (as valhalla1.openstreetmap.de), and one too old for either.
  const valhalla = (version: string, warn: boolean) => createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url?.startsWith('/status') ? { version } : { code: 'Ok', routes: [], ...(warn ? { warnings: [{ code: 208 }] } : {}) }));
  }).listen(0, '127.0.0.1');
  const servers = [valhalla('3.9.3-907fb22', false), valhalla('3.9.3', true), valhalla('3.0.9', false)];
  await Promise.all(servers.map(s => new Promise<void>(r => s.listening ? r() : s.once('listening', r))));
  try {
    service.save({ VALHALLA_BASE_URL: servers.map(s => 'http://127.0.0.1:' + (s.address() as { port: number }).port).join(',') });
    const result = await service.test('VALHALLA_BASE_URL');
    assert.deepEqual(result.servers?.map(s => [s.status, s.unpaved, s.tolls]), [[200, true, true], [200, true, 'soft'], [200, false, 'soft']]);
  } finally { for (const s of servers) s.close(); done(); }
});

test('switching a feature off hides its settings from the running app and keeps them for switching it back on', () => {
  const { service, done } = setup({ OSRM_BASE_URL: 'https://router.example.org', OSRM_DISABLE: 'false' });
  try {
    const key = fakeKey();
    service.save({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: key, GARAGE_BASE_URL: 'https://garage.example.org', GARAGE_API_KEY: key, RATE_LIMIT_PER_MINUTE: '50' });
    assert.ok(service.providers.routing);
    service.save({ TURNSTILE_DISABLE: 'true', GARAGE_DISABLE: 'true', OSRM_DISABLE: 'true', RATE_LIMIT_DISABLE: 'true' });
    const off = service.effective();
    for (const hidden of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'GARAGE_BASE_URL', 'GARAGE_API_KEY', 'OSRM_BASE_URL']) assert.equal(off[hidden], undefined, hidden);
    assert.equal(off.RATE_LIMIT_PER_MINUTE, '0');
    assert.equal(service.providers.routing, undefined, 'a feature set by the environment can be switched off too');
    assert.ok(service.views().find(v => v.key === 'TURNSTILE_SECRET_KEY')!.set);
    service.save({ TURNSTILE_DISABLE: null, GARAGE_DISABLE: null, OSRM_DISABLE: null, RATE_LIMIT_DISABLE: null });
    assert.equal(service.effective().TURNSTILE_SECRET_KEY, key);
    assert.equal(service.effective().GARAGE_API_KEY, key);
    assert.equal(service.effective().RATE_LIMIT_PER_MINUTE, '50');
    assert.ok(service.providers.routing);
  } finally { done(); }
});

test('place photos are on once the app is identified, until they are switched off', () => {
  const { service, done } = setup({});
  try {
    assert.equal(service.providers.photos, undefined);
    service.save({ PROVIDER_USER_AGENT: 'trip test' });
    assert.ok(service.providers.photos);
    service.save({ COMMONS_DISABLE: 'true' });
    assert.equal(service.providers.photos, undefined);
  } finally { done(); }
});

test('fire and road closure warnings are on until they are switched off', () => {
  const { service, done } = setup({});
  try {
    assert.ok(service.providers.alerts);
    service.save({ ROAD_ALERTS_DISABLE: 'true' });
    assert.equal(service.providers.alerts, undefined);
  } finally { done(); }
});

test('an off switch set to true in the environment wins and is locked; false leaves it to the app', () => {
  const locked = setup({ TURNSTILE_DISABLE: 'true', CROWDSEC_DISABLE: 'false' });
  try {
    const view = (key: string) => locked.service.views().find(v => v.key === key)!;
    assert.equal(view('TURNSTILE_DISABLE').locked, true);
    assert.throws(() => locked.service.save({ TURNSTILE_DISABLE: null }), /environment/);
    assert.equal(view('CROWDSEC_DISABLE').locked, false);
    locked.service.save({ CROWDSEC_DISABLE: 'true' });
    assert.equal(locked.service.effective().CROWDSEC_DISABLE, 'true');
    assert.throws(() => locked.service.save({ CROWDSEC_DISABLE: 'off' }), RangeError);
  } finally { locked.done(); }
});

test('the key made in the data folder can move to APP_SECRET_KEY without losing what is saved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-key-'));
  try {
    const sealed = createSecretBox({}, dir).seal('kept');
    const moved = readFileSync(join(dir, 'secret.key'), 'utf8');
    rmSync(join(dir, 'secret.key'));
    assert.equal(createSecretBox({ APP_SECRET_KEY: moved }, dir).open(sealed), 'kept');
    assert.equal(createSecretBox({ APP_SECRET_KEY: 'z'.repeat(40) }, dir).open(sealed), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Test says so when a places server answers with an error page instead of data', async () => {
  const { service, done } = setup();
  const up = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body><p>Error: runtime error: no database</p></body></html>')).listen(0, '127.0.0.1');
  await new Promise<void>(r => up.once('listening', r));
  try {
    service.save({ PROVIDER_USER_AGENT: 'trip test', OVERPASS_ENDPOINT: `http://127.0.0.1:${(up.address() as { port: number }).port}/api/interpreter` });
    const result = await service.test('OVERPASS_ENDPOINT');
    assert.equal(result.ok, false);
    assert.match(result.error!, /error page instead of data: Error: runtime error: no database/);
  } finally { up.close(); done(); }
});
