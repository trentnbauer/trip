import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';

const idea = (id: string, more = {}) => ({ id, dayNumber: 1, name: 'Mill', category: 'attraction', durationMinutes: 45, location: { label: 'Mill, Town', latitude: -37.8, longitude: 143.9 }, details: { source: { provider: 'geocoding' } }, ...more });

test('ideas waiting on a trip are saved, changed and removed for every device, and go with the trip', async t => {
  const store = openTripStore(':memory:'), server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); store.close(); });
  const trip = store.create({ name: 'Trip', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: { avoidTolls: false, avoidUnpaved: false, dailyDrivingMinutes: 180, dailyDrivingMaxMinutes: 300, interests: [], exclusions: [], requiredStops: [], lunch: '12:00', dinner: '18:00' } } as any);
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}/ideas`;
  const patch = async (body: unknown) => { const response = await fetch(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [response.status, (await response.json()).ideas] as const; };
  const list = async () => (await (await fetch(url)).json()).ideas;

  assert.deepEqual(await list(), []);
  assert.deepEqual(await patch({ save: [idea('a/1', { approximate: true, secret: 'x' }), idea('b')] }), [200, [idea('a/1', { approximate: true }), idea('b')]]);
  assert.deepEqual((await patch({ save: [idea('a/1', { dayNumber: 2 })], remove: ['b', 'gone'] }))[1], [idea('a/1', { dayNumber: 2 })]);
  assert.deepEqual(await list(), [idea('a/1', { dayNumber: 2 })]);

  for (const bad of [[], 'x', { other: 1 }, { save: {} }, { remove: [5] }, { save: [idea('')] }, { save: [idea('c', { dayNumber: 0 })] }, { save: [idea('c', { category: 'castle' })] },
    { save: [idea('c', { location: { label: 'x', latitude: 91, longitude: 0 } })] }, { save: [idea('c', { approximate: 'yes' })] }, { save: [idea('c'), idea('d', { name: '' })] }, { save: [idea('c', { details: { source: { provider: 'x' }, website: 'javascript:alert(1)' } })] }])
    assert.equal((await patch(bad))[0], 400, JSON.stringify(bad));
  assert.equal((await list()).length, 1, 'nothing is saved from a request that is refused');

  for (let n = 0; n < 3; n++) await patch({ save: Array.from({ length: 100 }, (_, i) => idea(`${n}-${i}`)) });
  assert.deepEqual([(await list()).length, (await list())[0].id], [200, '1-0'], 'the newest are kept');
  store.delete(trip.id);
  assert.deepEqual(store.listIdeas(trip.id), []);
});
