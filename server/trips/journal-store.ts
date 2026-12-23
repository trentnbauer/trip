import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { searchJournalEntries, validateJournalEntryInput, type JournalEntry, type JournalEntryInput } from './journal.ts';

type JournalRow = {
  id: string; trip_id: string; day_id: string | null; title: string | null; body: string;
  occurred_at: string; created_at: string; updated_at: string;
};
const fromRow = (row: JournalRow): JournalEntry => ({
  id: row.id, tripId: row.trip_id, ...(row.day_id ? { dayId: row.day_id } : {}),
  ...(row.title ? { title: row.title } : {}), body: row.body, occurredAt: row.occurred_at,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

export interface JournalStore {
  /** With an id, throws if another trip's entry has it. */
  create(tripId: string, input: JournalEntryInput, id?: string): JournalEntry;
  get(tripId: string, entryId: string): JournalEntry | undefined;
  list(tripId: string): JournalEntry[];
  search(tripId: string, query: string, limit?: number): JournalEntry[];
  update(tripId: string, entryId: string, input: JournalEntryInput): JournalEntry | undefined;
  delete(tripId: string, entryId: string): boolean;
  close(): void;
}

/** Opens the journal tables in Trip's existing SQLite database so normal Trip backups include journal entries. */
export function openJournalStore(databasePath: string): JournalStore {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS trip_journal_entries (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        day_id TEXT REFERENCES trip_days(id) ON DELETE SET NULL,
        title TEXT,
        body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trip_journal_entries_trip_time_idx
        ON trip_journal_entries(trip_id, occurred_at, created_at);`);
  } catch (error) { db.close(); throw error; }

  const get = db.prepare('SELECT * FROM trip_journal_entries WHERE trip_id = ? AND id = ?');
  const list = db.prepare('SELECT * FROM trip_journal_entries WHERE trip_id = ? ORDER BY occurred_at ASC, created_at ASC, id ASC');
  const insert = db.prepare(`INSERT INTO trip_journal_entries
    (id, trip_id, day_id, title, body, occurred_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const update = db.prepare(`UPDATE trip_journal_entries SET day_id = ?, title = ?, body = ?, occurred_at = ?, updated_at = ?
    WHERE trip_id = ? AND id = ?`);
  const remove = db.prepare('DELETE FROM trip_journal_entries WHERE trip_id = ? AND id = ?');

  return {
    create(tripId, raw, id = randomUUID()) {
      const input = validateJournalEntryInput(raw);
      const now = new Date().toISOString();
      const added = insert.run(id, tripId, input.dayId ?? null, input.title ?? null, input.body, input.occurredAt, now, now);
      if (!added.changes) throw new RangeError('This id is already in use.');
      return fromRow(get.get(tripId, id) as JournalRow);
    },
    get(tripId, entryId) {
      const row = get.get(tripId, entryId) as JournalRow | undefined;
      return row ? fromRow(row) : undefined;
    },
    list(tripId) { return (list.all(tripId) as JournalRow[]).map(fromRow); },
    search(tripId, query, limit = 50) { return searchJournalEntries(this.list(tripId), query, limit); },
    update(tripId, entryId, raw) {
      const input = validateJournalEntryInput(raw);
      const current = get.get(tripId, entryId) as JournalRow | undefined;
      if (!current) return undefined;
      update.run(input.dayId ?? null, input.title ?? null, input.body, input.occurredAt, new Date().toISOString(), tripId, entryId);
      return this.get(tripId, entryId);
    },
    delete(tripId, entryId) { return remove.run(tripId, entryId).changes > 0; },
    close() { db.close(); },
  };
}
