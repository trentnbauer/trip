import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import { openJournalStore } from './journal-store.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Journal API', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};

test('creates, lists, searches, updates and deletes journal entries over HTTP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journal = openJournalStore(path), trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, journalStore: journal })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { journal.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`, endpoint = `${origin}/api/trips/${trip.id}/journal`;
  const created = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dayId: day.id, title: 'First day', body: 'A good start.', occurredAt: '2027-03-12T08:00:00Z' }) });
  assert.equal(created.status, 201);
  const entry = await created.json() as { id: string; body: string };
  assert.equal(entry.body, 'A good start.');
  assert.equal((await (await fetch(endpoint)).json() as unknown[]).length, 1);
  assert.equal((await (await fetch(endpoint + '?q=GOOD START')).json() as unknown[]).length, 1);
  const patched = await fetch(endpoint + '/' + entry.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'Updated note.' }) });
  assert.equal((await patched.json() as { body: string }).body, 'Updated note.');
  const cleared = await fetch(endpoint + '/' + entry.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dayId: null }) });
  assert.equal((await cleared.json() as { dayId?: string }).dayId, undefined);
  assert.equal((await fetch(endpoint + '/' + entry.id, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(endpoint + '/' + entry.id, { method: 'DELETE' })).status, 404);
  const id = '3f0c7a52-6d1e-4b7a-9c55-0a1b2c3d4e5f', other = trips.create(tripInput());
  const post = (body: object, at = endpoint) => fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(res => res.status);
  assert.deepEqual([await post({ id, body: 'Lunch' }), await post({ id, body: 'Long lunch' })], [201, 200], 'sent again, it is not added twice');
  assert.deepEqual(journal.list(trip.id).map(n => [n.id, n.body]), [[id, 'Long lunch']]);
  assert.deepEqual([await post({ id, body: 'Mine' }, endpoint.replace(trip.id, other.id)), await post({ id: 'x', body: 'Lunch' })], [400, 400]);
  assert.equal(journal.list(trip.id)[0].body, 'Long lunch');
});

test('rejects a day from another trip and malformed journal input', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-api-validation-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journal = openJournalStore(path), first = trips.create(tripInput()), second = trips.create(tripInput());
  const foreignDay = trips.createDay(second.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, journalStore: journal })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { journal.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${first.id}/journal`;
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dayId: foreignDay.id, body: 'Not allowed.' }) });
  assert.equal(response.status, 400);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: ' ' }) })).status, 400);
});
