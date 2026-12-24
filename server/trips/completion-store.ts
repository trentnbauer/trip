import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { TripCompletionOutcome } from './completion.ts';

export interface TripLifecycleState {
  tripId: string;
  startedAt?: string;
  /** Read when the trip was started, so finishing it only needs the reading at the end. */
  startOdometer?: number;
  odometerUnit?: 'km' | 'mi';
  completedAt?: string;
  outcome?: TripCompletionOutcome;
}
export interface TripCompletionHistory {
  id: string;
  tripId: string;
  revisionId?: string;
  completedAt: string;
  outcome: TripCompletionOutcome;
  createdAt: string;
}
export interface TripCompletionStore {
  get(tripId: string): TripLifecycleState;
  start(tripId: string, startedAt: string, odometer?: { reading: number; unit: 'km' | 'mi' }): TripLifecycleState;
  complete(tripId: string, outcome: TripCompletionOutcome, revisionId?: string): TripLifecycleState;
  /** Back to under way, or to planned if it was never started: when it started and the odometer then are kept. */
  reopen(tripId: string): boolean;
  history(tripId: string): TripCompletionHistory[];
  /** When each trip that is under way was started, by trip ID. */
  started(): Record<string, string>;
  close(): void;
}
type StateRow = { trip_id: string; started_at: string | null; start_odometer: number | null; odometer_unit: string | null; completed_at: string | null; outcome_json: string | null };
type HistoryRow = { id: string; trip_id: string; revision_id: string | null; completed_at: string; outcome_json: string; created_at: string };
const validTimestamp = (value: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const stateFromRow = (row?: StateRow): TripLifecycleState => !row ? { tripId: '' } : ({
  tripId: row.trip_id, ...(row.started_at ? { startedAt: row.started_at } : {}),
  ...(row.start_odometer !== null && row.start_odometer !== undefined ? { startOdometer: row.start_odometer, odometerUnit: row.odometer_unit === 'mi' ? 'mi' as const : 'km' as const } : {}),
  ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  ...(row.completed_at && row.outcome_json ? { outcome: JSON.parse(row.outcome_json) as TripCompletionOutcome } : {}),
});
const historyFromRow = (row: HistoryRow): TripCompletionHistory => ({
  id: row.id, tripId: row.trip_id, ...(row.revision_id ? { revisionId: row.revision_id } : {}),
  completedAt: row.completed_at, outcome: JSON.parse(row.outcome_json) as TripCompletionOutcome, createdAt: row.created_at,
});

/** Stores lifecycle metadata beside trips; history is retained when a completed trip is reopened. */
export function openTripCompletionStore(databasePath: string): TripCompletionStore {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS trip_lifecycle (
        trip_id TEXT PRIMARY KEY NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        started_at TEXT,
        completed_at TEXT,
        outcome_json TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trip_completion_history (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        revision_id TEXT,
        completed_at TEXT NOT NULL,
        outcome_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trip_completion_history_trip_time_idx
        ON trip_completion_history(trip_id, completed_at DESC);`);
    const columns = new Set((db.prepare('PRAGMA table_info(trip_lifecycle)').all() as { name: string }[]).map(c => c.name));
    if (!columns.has('start_odometer')) db.exec('ALTER TABLE trip_lifecycle ADD COLUMN start_odometer REAL; ALTER TABLE trip_lifecycle ADD COLUMN odometer_unit TEXT;');
  } catch (error) { db.close(); throw error; }
  const setOdometer = db.prepare('UPDATE trip_lifecycle SET start_odometer = ?, odometer_unit = ? WHERE trip_id = ?');
  const select = db.prepare('SELECT * FROM trip_lifecycle WHERE trip_id = ?');
  const insertState = db.prepare(`INSERT INTO trip_lifecycle (trip_id, started_at, completed_at, outcome_json, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(trip_id) DO UPDATE SET
    started_at = excluded.started_at, completed_at = excluded.completed_at, outcome_json = excluded.outcome_json, updated_at = excluded.updated_at`);
  const insertHistory = db.prepare(`INSERT INTO trip_completion_history (id, trip_id, revision_id, completed_at, outcome_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const selectHistory = db.prepare('SELECT * FROM trip_completion_history WHERE trip_id = ? ORDER BY completed_at DESC, created_at DESC');
  const updateReopen = db.prepare('UPDATE trip_lifecycle SET completed_at = NULL, outcome_json = NULL, updated_at = ? WHERE trip_id = ?');
  const transaction = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const readState = (tripId: string): TripLifecycleState => {
    const row = select.get(tripId) as StateRow | undefined;
    return row ? stateFromRow(row) : { tripId };
  };
  return {
    get: readState,
    start(tripId, startedAt, odometer) {
      if (!validTimestamp(startedAt)) throw new RangeError('Actual start time must be a valid ISO 8601 timestamp.');
      if (odometer && !(Number.isFinite(odometer.reading) && odometer.reading >= 0 && (odometer.unit === 'km' || odometer.unit === 'mi'))) throw new RangeError('Odometer reading must be a non-negative number in km or mi.');
      return transaction(() => {
        const current = readState(tripId);
        if (current.completedAt) throw new RangeError('Completed trips must be reopened before starting again.');
        if (!current.startedAt) insertState.run(tripId, startedAt, null, null, new Date().toISOString());
        if (odometer) setOdometer.run(odometer.reading, odometer.unit, tripId);
        return readState(tripId);
      });
    },
    complete(tripId, outcome, revisionId) {
      if (outcome.tripId !== tripId) throw new TypeError('Completion outcome belongs to a different trip.');
      return transaction(() => {
        const current = readState(tripId);
        if (current.completedAt) throw new RangeError('Trip is already completed; reopen it before completing again.');
        const createdAt = new Date().toISOString();
        insertHistory.run(randomUUID(), tripId, revisionId ?? null, outcome.completedAt, JSON.stringify(outcome), createdAt);
        insertState.run(tripId, current.startedAt ?? outcome.actualStartedAt ?? null, outcome.completedAt, JSON.stringify(outcome), createdAt);
        return readState(tripId);
      });
    },
    reopen(tripId) {
      return transaction(() => updateReopen.run(new Date().toISOString(), tripId).changes > 0);
    },
    history(tripId) { return (selectHistory.all(tripId) as HistoryRow[]).map(historyFromRow); },
    started() {
      const rows = db.prepare('SELECT trip_id, started_at FROM trip_lifecycle WHERE started_at IS NOT NULL AND completed_at IS NULL').all() as Array<{ trip_id: string; started_at: string }>;
      return Object.fromEntries(rows.map(row => [row.trip_id, row.started_at]));
    },
    close() { db.close(); },
  };
}
