import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { openTripStore } from './trips/store.ts';

const pw = (tag: string) => [tag, 'words', 'for', 'testing'].join('-');
const home = { label: 'Lorne VIC', latitude: -38.54, longitude: 143.97 };
const place = { id: 'overpass:node/1', name: 'Erskine Falls', category: 'scenic_lookout', durationMinutes: 45, location: home, details: { source: { provider: 'overpass' } } };
const vehicle = { id: 'v1', name: 'Outback', economy: 8.4, townEconomy: '', highwayEconomy: '', unit: 'l100', tankLitres: 63, roads: 'sealed_only', offRoad: false };

async function setup(disabled = false) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-preferences-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const { log, warn } = console; console.log = console.warn = () => {};
  const auth = new Auth({ store, disabled });
  Object.assign(console, { log, warn });
  const server = createServer(createHandler({ tripStore: store, auth })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, method = 'GET', body?: unknown, cookie?: string) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  return { call, store, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('settings are saved to the account, key by key, and only their owner sees them', async () => {
  const { call, store, done } = await setup();
  try {
    assert.equal((await call('/api/me/preferences')).status, 401);
    const ada = (await call('/api/auth/setup', 'POST', { name: 'ada@example.com', newPassword: pw('a') })).cookie!;
    const added = (await call('/api/admin/users', 'POST', { name: 'mia@example.com' }, ada)).body;
    const mia = (await call('/api/auth/claim', 'POST', { name: 'mia@example.com', setupCode: added.setupCode, newPassword: pw('m') })).cookie!;
    assert.deepEqual((await call('/api/me/preferences', 'GET', undefined, ada)).body, { preferences: {} });
    assert.equal((await call('/api/me/preferences', 'PATCH', { home, vehicles: [vehicle] }, ada)).status, 200);
    assert.equal((await call('/api/me/preferences', 'PATCH', { visitMinutes: 90 }, ada)).status, 200);
    assert.deepEqual((await call('/api/me/preferences', 'GET', undefined, ada)).body.preferences, { home, vehicles: [vehicle], visitMinutes: 90 });
    assert.deepEqual((await call('/api/me/preferences', 'GET', undefined, mia)).body.preferences, {}, 'nobody else gets them');
    await call('/api/me/preferences', 'PATCH', { sealed: false }, mia);
    await call('/api/admin/users/' + added.user.id, 'DELETE', undefined, ada);
    assert.deepEqual(store.getUserPreferences(added.user.id), {}, 'they go with the account');
  } finally { done(); }
});

test('settings that are not what the app saves are refused, and nothing is saved', async () => {
  const { call, done } = await setup();
  try {
    const ada = (await call('/api/auth/setup', 'POST', { name: 'ada@example.com', newPassword: pw('a') })).cookie!;
    for (const bad of [{}, [], null, 'x', { unknown: 1 }, { ['__proto__x']: 1 }, { visitMinutes: '45' }, { visitMinutes: 1441 }, { dayStart: '25:00' }, { accent: 'red;' }, { home: { ...home, latitude: 91 } },
      { vehicles: [{ ...vehicle, unit: 'furlongs' }] }, { vehicles: [{ ...vehicle, name: { a: 1 } }] }, { vehicles: [null] }, { vehicles: [{ ...vehicle, extra: 1 }] }, { packingLists: [{ name: 'a' }] }, { packingHidden: ['beach'] }, { savedPlaces: [{ ...place, category: 'moon' }] }, { savedPlaces: [{ ...place, extra: 1 }] }, { savedPlaces: Array(201).fill(place) }, { sealed: false, distance: 'ly' }]) {
      assert.equal((await call('/api/me/preferences', 'PATCH', bad, ada)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call('/api/me/preferences', 'POST', { sealed: true }, ada)).status, 405);
    assert.deepEqual((await call('/api/me/preferences', 'GET', undefined, ada)).body.preferences, {});
    assert.equal((await call('/api/me/preferences', 'PATCH', { home: null, fuelPrice: '', accent: '', packingLists: [{ name: 'Beach', items: ['Towels'] }], packingHidden: ['camping'], savedPlaces: [place], garageUnits: 'mi:us_gal' }, ada)).status, 200);
  } finally { done(); }
});

test('with sign-in off there is no account to save settings to', async () => {
  const { call, done } = await setup(true);
  try { assert.equal((await call('/api/me/preferences')).status, 409); } finally { done(); }
});
