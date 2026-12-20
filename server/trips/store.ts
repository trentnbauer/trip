import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Trip, TripStatus } from './model.ts';
import type { TripCreateInput } from './validation.ts';

const SCHEMA_VERSION = 1;
const STATUSES = new Set<TripStatus>(['draft', 'planned', 'completed', 'archived']);

type TripRow = {
  id: string;
  name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  start_location: string;
  end_location: string | null;
  preferences: string;
  created_at: string;
  updated_at: string;
};

export interface TripStore {
  create(input: TripCreateInput): Trip;
  get(id: string): Trip | undefined;
  list(): Trip[];
  update(trip: Trip): boolean;
  delete(id: string): boolean;
  close(): void;
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version > SCHEMA_VERSION) {
    throw new Error(`Trip database schema version ${row.user_version} is newer than this app supports.`);
  }
  if (row.user_version === SCHEMA_VERSION) return;

  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE trips (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      status TEXT NOT NULL CHECK (status IN ('draft', 'planned', 'completed', 'archived')),
      start_date TEXT,
      end_date TEXT,
      start_location TEXT NOT NULL,
      end_location TEXT,
      preferences TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX trips_updated_at_idx ON trips(updated_at DESC);
    PRAGMA user_version = ${SCHEMA_VERSION};
    COMMIT;
  `);
}

function fromRow(row: TripRow): Trip {
  if (!STATUSES.has(row.status as TripStatus)) throw new Error('Trip database contains an unsupported status.');
  return {
    id: row.id,
    name: row.name,
    status: row.status as TripStatus,
    ...(row.start_date ? { startDate: row.start_date } : {}),
    ...(row.end_date ? { endDate: row.end_date } : {}),
    startLocation: JSON.parse(row.start_location),
    ...(row.end_location ? { endLocation: JSON.parse(row.end_location) } : {}),
    preferences: JSON.parse(row.preferences),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Opens the app's SQLite database and applies any pending schema migrations. */
export function openTripStore(databasePath = join(process.env.DATA_DIR || resolve('data'), 'trips.sqlite')): TripStore {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const insert = db.prepare(`
    INSERT INTO trips (id, name, status, start_date, end_date, start_location, end_location, preferences, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectById = db.prepare('SELECT * FROM trips WHERE id = ?');
  const selectAll = db.prepare('SELECT * FROM trips ORDER BY updated_at DESC, id ASC');
  const update = db.prepare(`
    UPDATE trips SET name = ?, status = ?, start_date = ?, end_date = ?, start_location = ?,
      end_location = ?, preferences = ?, updated_at = ? WHERE id = ?
  `);
  const remove = db.prepare('DELETE FROM trips WHERE id = ?');

  return {
    create(input) {
      const now = new Date().toISOString();
      const trip: Trip = {
        id: randomUUID(),
        name: input.name,
        status: 'draft',
        ...(input.startDate ? { startDate: input.startDate } : {}),
        ...(input.endDate ? { endDate: input.endDate } : {}),
        startLocation: structuredClone(input.startLocation),
        ...(input.endLocation ? { endLocation: structuredClone(input.endLocation) } : {}),
        preferences: structuredClone(input.preferences),
        createdAt: now,
        updatedAt: now,
      };
      insert.run(
        trip.id, trip.name, trip.status, trip.startDate ?? null, trip.endDate ?? null,
        JSON.stringify(trip.startLocation), trip.endLocation ? JSON.stringify(trip.endLocation) : null,
        JSON.stringify(trip.preferences), trip.createdAt, trip.updatedAt,
      );
      return trip;
    },
    get(id) {
      const row = selectById.get(id) as TripRow | undefined;
      return row ? fromRow(row) : undefined;
    },
    list() {
      return (selectAll.all() as TripRow[]).map(fromRow);
    },
    update(trip) {
      const result = update.run(
        trip.name, trip.status, trip.startDate ?? null, trip.endDate ?? null,
        JSON.stringify(trip.startLocation), trip.endLocation ? JSON.stringify(trip.endLocation) : null,
        JSON.stringify(trip.preferences), new Date().toISOString(), trip.id,
      );
      return Number(result.changes) > 0;
    },
    delete(id) {
      return Number(remove.run(id).changes) > 0;
    },
    close() {
      db.close();
    },
  };
}
