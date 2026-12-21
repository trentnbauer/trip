import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ParsedGpxTrack } from './gpx.ts';

export interface TripTrackMetadata extends ParsedGpxTrack {
  id: string;
  tripId: string;
  uploadedAt: string;
}
export interface StoredTripTrack extends TripTrackMetadata { data: Uint8Array }
export interface TripTrackStore {
  create(tripId: string, data: Uint8Array, parsed: ParsedGpxTrack): TripTrackMetadata;
  list(tripId: string): TripTrackMetadata[];
  latest(tripId: string): TripTrackMetadata | undefined;
  get(tripId: string, trackId: string): StoredTripTrack | undefined;
  delete(tripId: string, trackId: string): boolean;
  close(): void;
}
type TrackRow = {
  id: string; trip_id: string; point_count: number; segment_count: number; distance_metres: number;
  started_at: string | null; ended_at: string | null; duration_seconds: number | null;
  uploaded_at: string; data: Uint8Array;
};
const fromRow = (row: TrackRow): TripTrackMetadata => ({
  id: row.id, tripId: row.trip_id, pointCount: row.point_count, segmentCount: row.segment_count,
  distanceMetres: row.distance_metres, ...(row.started_at ? { startedAt: row.started_at } : {}),
  ...(row.ended_at ? { endedAt: row.ended_at } : {}),
  ...(row.duration_seconds !== null ? { durationSeconds: row.duration_seconds } : {}),
  uploadedAt: row.uploaded_at,
});

/** Stores original GPX files and parsed measurements in Trip's existing SQLite database. */
export function openTripTrackStore(databasePath: string): TripTrackStore {
  const db = new DatabaseSync(databasePath);
  try {
    // secure_delete: a removed track's points are overwritten, not left in free pages of the database file.
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS trip_tracks (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        point_count INTEGER NOT NULL CHECK (point_count >= 2),
        segment_count INTEGER NOT NULL CHECK (segment_count >= 1),
        distance_metres REAL NOT NULL CHECK (distance_metres >= 0),
        started_at TEXT,
        ended_at TEXT,
        duration_seconds REAL,
        uploaded_at TEXT NOT NULL,
        data BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trip_tracks_trip_time_idx ON trip_tracks(trip_id, uploaded_at DESC);`);
  } catch (error) { db.close(); throw error; }
  const insert = db.prepare(`INSERT INTO trip_tracks
    (id, trip_id, point_count, segment_count, distance_metres, started_at, ended_at, duration_seconds, uploaded_at, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const select = db.prepare('SELECT * FROM trip_tracks WHERE trip_id = ? AND id = ?');
  const list = db.prepare(`SELECT id, trip_id, point_count, segment_count, distance_metres, started_at, ended_at, duration_seconds, uploaded_at
    FROM trip_tracks WHERE trip_id = ? ORDER BY uploaded_at DESC, id ASC`);
  const latest = db.prepare(`SELECT id, trip_id, point_count, segment_count, distance_metres, started_at, ended_at, duration_seconds, uploaded_at
    FROM trip_tracks WHERE trip_id = ? ORDER BY uploaded_at DESC, id ASC LIMIT 1`);
  const remove = db.prepare('DELETE FROM trip_tracks WHERE trip_id = ? AND id = ?');
  return {
    create(tripId, data, parsed) {
      const id = randomUUID(), uploadedAt = new Date().toISOString();
      insert.run(id, tripId, parsed.pointCount, parsed.segmentCount, parsed.distanceMetres,
        parsed.startedAt ?? null, parsed.endedAt ?? null, parsed.durationSeconds ?? null, uploadedAt, data);
      return fromRow(select.get(tripId, id) as TrackRow);
    },
    list(tripId) { return (list.all(tripId) as Omit<TrackRow, 'data'>[]).map(row => fromRow({ ...row, data: new Uint8Array() })); },
    latest(tripId) {
      const row = latest.get(tripId) as Omit<TrackRow, 'data'> | undefined;
      return row ? fromRow({ ...row, data: new Uint8Array() }) : undefined;
    },
    get(tripId, trackId) {
      const row = select.get(tripId, trackId) as TrackRow | undefined;
      return row ? { ...fromRow(row), data: row.data } : undefined;
    },
    delete(tripId, trackId) { return remove.run(tripId, trackId).changes > 0; },
    close() { db.close(); },
  };
}
