import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchJournalEntries, validateJournalEntryInput, type JournalEntry } from './journal.ts';

const entries: JournalEntry[] = [
  { id: '1', tripId: 'trip-1', dayId: 'day-1', title: 'Coastal walk', body: 'Stopped for a long coastal photography walk.', occurredAt: '2026-12-22T10:00:00Z', createdAt: '2026-12-22T10:01:00Z', updatedAt: '2026-12-22T10:01:00Z' },
  { id: '2', tripId: 'trip-1', title: 'Fuel stop', body: 'Filled up before the mountain road.', occurredAt: '2026-12-21T10:00:00Z', createdAt: '2026-12-21T10:01:00Z', updatedAt: '2026-12-21T10:01:00Z' },
  { id: '3', tripId: 'trip-1', title: 'Photo notes', body: 'Photographed the coastline at dusk.', occurredAt: '2026-12-23T10:00:00Z', createdAt: '2026-12-23T10:01:00Z', updatedAt: '2026-12-23T10:01:00Z' },
];

test('validates and normalises journal entries with a deterministic default time', () => {
  assert.deepEqual(validateJournalEntryInput({ title: '  Notes  ', body: '  A day on the road.  ', dayId: 'day-1' },
    new Date('2026-12-21T08:00:00Z')), {
    dayId: 'day-1', title: 'Notes', body: 'A day on the road.', occurredAt: '2026-12-21T08:00:00.000Z',
  });
  assert.equal(validateJournalEntryInput({ body: 'Clear the day association', dayId: null }).dayId, undefined);
});

test('rejects empty, oversized and invalid journal payloads', () => {
  assert.throws(() => validateJournalEntryInput(null), /must be an object/);
  assert.throws(() => validateJournalEntryInput({ body: '   ' }), /text is required/);
  assert.throws(() => validateJournalEntryInput({ body: 'ok', title: 'x'.repeat(121) }), /120 characters/);
  assert.throws(() => validateJournalEntryInput({ body: 'x'.repeat(20001) }), /20,000 characters/);
  assert.throws(() => validateJournalEntryInput({ body: 'ok', occurredAt: 'yesterday' }), /valid ISO 8601/);
  assert.throws(() => validateJournalEntryInput({ body: 'ok', dayId: '' }), /day ID is invalid/);
});

test('search requires every term, ignores case and diacritics, and sorts newest first', () => {
  assert.deepEqual(searchJournalEntries(entries, 'COASTAL PHOTO').map(entry => entry.id), ['1']);
  assert.deepEqual(searchJournalEntries(entries, 'photography').map(entry => entry.id), ['1']);
  assert.deepEqual(searchJournalEntries(entries, '').map(entry => entry.id), ['3', '1', '2']);
});

test('search limits are bounded', () => {
  assert.equal(searchJournalEntries(entries, '', 0).length, 1);
  assert.equal(searchJournalEntries(entries, '', 1000).length, 3);
});
