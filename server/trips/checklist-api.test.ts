import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-checklist-api-'));
  const databasePath = join(directory, 'trips.sqlite');
  const store = openTripStore(databasePath);
  const parsed = parseTripCreate({
    name: 'Checklist test trip',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { base: `http://127.0.0.1:${address.port}`, tripId: trip.id, databasePath, store };
}

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates, lists, completes, edits and deletes checklist items', async t => {
  const { base, tripId } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/checklist`;
  assert.deepEqual(await (await fetch(endpoint)).json(), { items: [] });

  const created = await fetch(endpoint, json({ text: '  Check camera batteries  ' }));
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location') ?? '', /\/checklist\//);
  const item = (await created.json() as { item: { id: string; text: string; order: number } }).item;
  assert.equal(item.text, 'Check camera batteries');
  assert.equal(item.order, 1);

  const completed = await fetch(`${endpoint}/${item.id}`, json({ completed: true }, 'PATCH'));
  assert.equal(completed.status, 200);
  const completedItem = (await completed.json() as { item: { completedAt?: string } }).item;
  assert.ok(completedItem.completedAt);

  const edited = await fetch(`${endpoint}/${item.id}`, json({ text: 'Pack camera batteries', completed: false }, 'PATCH'));
  assert.equal(edited.status, 200);
  const editedItem = (await edited.json() as { item: { text: string; completedAt?: string } }).item;
  assert.equal(editedItem.text, 'Pack camera batteries');
  assert.equal(editedItem.completedAt, undefined);

  assert.equal((await fetch(`${endpoint}/${item.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(`${endpoint}/${item.id}`)).status, 404);
});

test('reorders checklist items and rejects incomplete or duplicate order lists', async t => {
  const { base, tripId } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/checklist`;
  const first = (await (await fetch(endpoint, json({ text: 'First' }))).json() as { item: { id: string } }).item;
  const second = (await (await fetch(endpoint, json({ text: 'Second' }))).json() as { item: { id: string } }).item;
  const third = (await (await fetch(endpoint, json({ text: 'Third' }))).json() as { item: { id: string } }).item;

  const reordered = await fetch(endpoint + '/reorder', json({ itemIds: [third.id, first.id, second.id] }, 'PUT'));
  assert.equal(reordered.status, 200);
  const items = (await reordered.json() as { items: Array<{ id: string; order: number }> }).items;
  assert.deepEqual(items.map(item => [item.id, item.order]), [[third.id, 1], [first.id, 2], [second.id, 3]]);

  assert.equal((await fetch(endpoint + '/reorder', json({ itemIds: [first.id, first.id, second.id] }, 'PUT'))).status, 400);
  assert.equal((await fetch(endpoint + '/reorder', json({ itemIds: [first.id] }, 'PUT'))).status, 400);
});

test('validates checklist input, caps list size and handles missing trips', async t => {
  const { base, tripId, store, databasePath } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/checklist`;
  assert.equal((await fetch(endpoint, json({ text: '   ' }))).status, 400);
  assert.equal((await fetch(endpoint, json({ text: 'x'.repeat(241) }))).status, 400);
  assert.equal((await fetch(endpoint, json({ text: 'Valid', unknown: true }))).status, 400);

  for (let index = 0; index < 200; index++) store.createChecklistItem(tripId, 'Item ' + index);
  assert.equal((await fetch(endpoint, json({ text: 'Too many' }))).status, 400);
  assert.equal((await fetch(`${base}/api/trips/missing/checklist`)).status, 404);
  assert.equal((await fetch(endpoint, { method: 'DELETE' })).status, 405);

  const database = new DatabaseSync(databasePath);
  assert.equal((database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 16);
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM trip_checklist_items WHERE trip_id = ?').get(tripId) as { count: number }).count, 200);
  database.close();
});
