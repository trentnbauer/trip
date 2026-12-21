import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';
import { openJournalStore } from './journal-store.ts';
import { backupTripDatabase } from './backup.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Journal test', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};

test('persists, searches, updates and deletes journal entries in the Trip database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journal = openJournalStore(path);
  t.after(() => { journal.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', startLocation: null, endLocation: null, notes: '' });
  const entry = journal.create(trip.id, { dayId: day.id, title: 'Morning', body: 'Coffee before the drive.', occurredAt: '2027-03-12T08:00:00Z' });
  journal.create(trip.id, { title: 'Lookout', body: 'A scenic photography stop.', occurredAt: '2027-03-12T11:00:00Z' });
  assert.equal(journal.list(trip.id).length, 2);
  assert.deepEqual(journal.search(trip.id, 'SCENIC PHOTO').map(e => e.id), [journal.list(trip.id)[1].id]);
  const updated = journal.update(trip.id, entry.id, { body: 'Coffee and a map.', occurredAt: entry.occurredAt });
  assert.equal(updated?.body, 'Coffee and a map.');
  assert.equal(journal.delete(trip.id, entry.id), true);
  assert.equal(journal.delete(trip.id, entry.id), false);
});

test('journal entries are included in normal Trip database backups and cascade with trips', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-backup-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journal = openJournalStore(path);
  t.after(() => { journal.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  journal.create(trip.id, { body: 'Backup me.', occurredAt: '2027-03-12T08:00:00Z' });
  const backup = backupTripDatabase(path, join(dir, 'backup.sqlite'));
  const restoredTrips = openTripStore(backup), restoredJournal = openJournalStore(backup);
  t.after(() => { restoredJournal.close(); restoredTrips.close(); });
  assert.equal(restoredJournal.list(trip.id)[0].body, 'Backup me.');
  assert.equal(restoredTrips.delete(trip.id), true);
  assert.deepEqual(restoredJournal.list(trip.id), []);
});
