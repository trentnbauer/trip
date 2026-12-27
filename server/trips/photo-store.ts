import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { JpegExifMetadata } from './photo-metadata.ts';
import type { ValidatedPhotoUpload } from './photo-upload.ts';

/** manual: pinned by hand; gps: the camera's position; track: the recorded track at the time it was taken, or exactly at the stop visited around then. */
export type PhotoPlacementMethod = 'manual' | 'gps' | 'track' | 'unassigned';
export interface TripPhotoMetadata {
  id: string; tripId: string; dayId?: string; stopId?: string;
  mimeType: string; byteLength: number; sha256: string; thumbnailByteLength?: number; takenAt?: string;
  latitude?: number; longitude?: number; orientation?: number;
  placementMethod: PhotoPlacementMethod; uploadedAt: string;
}
export interface StoredTripPhoto extends TripPhotoMetadata { data: Uint8Array }
export interface CreateTripPhotoInput {
  tripId: string; dayId?: string; stopId?: string;
  upload: ValidatedPhotoUpload; metadata: JpegExifMetadata;
  data: Uint8Array; thumbnail?: Uint8Array; placementMethod: PhotoPlacementMethod;
}
export interface TripPhotoStore {
  /** id: named by the app, so an upload sent again is the same photo. */
  create(input: CreateTripPhotoInput, id?: string): TripPhotoMetadata;
  list(tripId: string): TripPhotoMetadata[];
  /** One photo as in the list, without its picture. */
  about(tripId: string, photoId: string): TripPhotoMetadata | undefined;
  get(tripId: string, photoId: string): StoredTripPhoto | undefined;
  getThumbnail(tripId: string, photoId: string): Uint8Array | undefined;
  delete(tripId: string, photoId: string): boolean;
  /** Pins a photo where someone says it was taken, replacing any camera position. A track position only fills a photo nobody has placed. */
  /** How many photos this trip has, and the bytes all trips' photos take, thumbnails included. */
  usage(tripId: string): { tripPhotos: number; totalBytes: number };
  place(tripId: string, photoId: string, at: { latitude: number; longitude: number; dayId?: string; stopId?: string }, method?: 'manual' | 'track'): TripPhotoMetadata | undefined;
  /** Takes photos off the spots the track gave them when that relied on the trip's time zone, so they are placed again in its new one. */
  forgetZonedPlacements(tripId: string): void;
  close(): void;
}
type PhotoRow = {
  id: string; trip_id: string; day_id: string | null; stop_id: string | null;
  mime_type: string; byte_length: number; sha256: string; taken_at: string | null;
  latitude: number | null; longitude: number | null; orientation: number | null;
  placement_method: PhotoPlacementMethod; uploaded_at: string; data: Uint8Array;
  thumbnail_data: Uint8Array | null; thumbnail_byte_length: number | null;
};
type ListedRow = Omit<PhotoRow, 'data' | 'thumbnail_data'>;
const metadataFromRow = (row: ListedRow): TripPhotoMetadata => ({
  id: row.id, tripId: row.trip_id, ...(row.day_id ? { dayId: row.day_id } : {}),
  ...(row.stop_id ? { stopId: row.stop_id } : {}), mimeType: row.mime_type,
  byteLength: row.byte_length, sha256: row.sha256,
  ...(row.thumbnail_byte_length !== null ? { thumbnailByteLength: row.thumbnail_byte_length } : {}),
  ...(row.taken_at ? { takenAt: row.taken_at } : {}),
  ...(row.latitude !== null ? { latitude: row.latitude } : {}),
  ...(row.longitude !== null ? { longitude: row.longitude } : {}),
  ...(row.orientation !== null ? { orientation: row.orientation } : {}),
  placementMethod: row.placement_method, uploadedAt: row.uploaded_at,
});

/** Stores originals and bounded thumbnails in SQLite so normal backups include both. */
export function openTripPhotoStore(databasePath: string): TripPhotoStore {
  const db = new DatabaseSync(databasePath);
  try {
    // secure_delete: a removed photo's bytes are overwritten, not left in free pages of the database file.
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS trip_photos (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        day_id TEXT REFERENCES trip_days(id) ON DELETE SET NULL,
        stop_id TEXT REFERENCES stops(id) ON DELETE SET NULL,
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
        byte_length INTEGER NOT NULL CHECK (byte_length > 0),
        sha256 TEXT NOT NULL,
        taken_at TEXT,
        latitude REAL,
        longitude REAL,
        orientation INTEGER,
        placement_method TEXT NOT NULL CHECK (placement_method IN ('manual', 'gps', 'track', 'unassigned')),
        uploaded_at TEXT NOT NULL,
        data BLOB NOT NULL,
        thumbnail_data BLOB,
        thumbnail_byte_length INTEGER
      );
      `);
    const columns = new Set((db.prepare('PRAGMA table_info(trip_photos)').all() as { name: string }[]).map(column => column.name));
    if (!columns.has('thumbnail_data')) db.exec('ALTER TABLE trip_photos ADD COLUMN thumbnail_data BLOB;');
    if (!columns.has('thumbnail_byte_length')) db.exec('ALTER TABLE trip_photos ADD COLUMN thumbnail_byte_length INTEGER;');
    const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'trip_photos'").get() as { sql: string };
    if (!table.sql.includes("'track'")) {
      // SQLite can't change a CHECK, so the table is rebuilt with the 'track' placement allowed.
      db.exec(`BEGIN; ALTER TABLE trip_photos RENAME TO trip_photos_old;
        ${table.sql.replace("'gps', 'unassigned'", "'gps', 'track', 'unassigned'")};
        INSERT INTO trip_photos SELECT * FROM trip_photos_old; DROP TABLE trip_photos_old; COMMIT;`);
    }
    // Holds all that is listed about a photo. The table keeps the thumbnail's size behind the picture, so reading it there reads every picture.
    db.exec(`CREATE INDEX IF NOT EXISTS trip_photos_list_idx ON trip_photos(trip_id, uploaded_at DESC, id, day_id, stop_id, mime_type, byte_length, sha256, taken_at, latitude, longitude, orientation, placement_method, thumbnail_byte_length);
      DROP INDEX IF EXISTS trip_photos_trip_time_idx;`);
  } catch (error) { db.close(); throw error; }
  const insert = db.prepare(`INSERT INTO trip_photos
    (id, trip_id, day_id, stop_id, mime_type, byte_length, sha256, taken_at, latitude, longitude, orientation, placement_method, uploaded_at, data, thumbnail_data, thumbnail_byte_length)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const select = db.prepare('SELECT * FROM trip_photos WHERE trip_id = ? AND id = ?');
  const about = `SELECT id, trip_id, day_id, stop_id, mime_type, byte_length, sha256, taken_at, latitude, longitude, orientation, placement_method, uploaded_at, thumbnail_byte_length
    FROM trip_photos INDEXED BY trip_photos_list_idx WHERE trip_id = ?`;
  const one = db.prepare(about + ' AND id = ?');
  const list = db.prepare(`${about} ORDER BY uploaded_at DESC, id ASC`);
  const thumbnail = db.prepare('SELECT thumbnail_data FROM trip_photos WHERE trip_id = ? AND id = ?');
  const remove = db.prepare('DELETE FROM trip_photos WHERE trip_id = ? AND id = ?');
  return {
    create(input, id = randomUUID()) {
      const uploadedAt = new Date().toISOString();
      insert.run(id, input.tripId, input.dayId ?? null, input.stopId ?? null, input.upload.mimeType,
        input.upload.byteLength, input.upload.sha256, input.metadata.takenAt ?? null,
        input.metadata.latitude ?? null, input.metadata.longitude ?? null, input.metadata.orientation ?? null,
        input.placementMethod, uploadedAt, input.data, input.thumbnail ?? null, input.thumbnail?.byteLength ?? null);
      return metadataFromRow(one.get(input.tripId, id) as ListedRow);
    },
    list(tripId) { return (list.all(tripId) as ListedRow[]).map(metadataFromRow); },
    about(tripId, photoId) { const row = one.get(tripId, photoId) as ListedRow | undefined; return row && metadataFromRow(row); },
    get(tripId, photoId) {
      const row = select.get(tripId, photoId) as PhotoRow | undefined;
      return row ? { ...metadataFromRow(row), data: row.data } : undefined;
    },
    getThumbnail(tripId, photoId) {
      const row = thumbnail.get(tripId, photoId) as { thumbnail_data: Uint8Array | null } | undefined;
      return row?.thumbnail_data ?? undefined;
    },
    delete(tripId, photoId) { return remove.run(tripId, photoId).changes > 0; },
    usage(tripId) {
      const trip = db.prepare('SELECT COUNT(*) AS n FROM trip_photos WHERE trip_id = ?').get(tripId) as { n: number };
      const all = db.prepare('SELECT COALESCE(SUM(byte_length + COALESCE(thumbnail_byte_length, 0)), 0) AS bytes FROM trip_photos').get() as { bytes: number };
      return { tripPhotos: trip.n, totalBytes: all.bytes };
    },
    forgetZonedPlacements(tripId) {
      db.prepare(`UPDATE trip_photos SET latitude = NULL, longitude = NULL, day_id = NULL, stop_id = NULL, placement_method = 'unassigned'
        WHERE trip_id = ? AND placement_method = 'track' AND taken_at NOT GLOB '*Z' AND taken_at NOT GLOB '*[+-][0-9][0-9]:[0-9][0-9]'`).run(tripId);
    },
    place(tripId, photoId, at, method = 'manual') {
      if (db.prepare(`UPDATE trip_photos SET latitude = ?, longitude = ?, placement_method = ?, day_id = COALESCE(?, day_id), stop_id = COALESCE(?, stop_id)
        WHERE trip_id = ? AND id = ?${method === 'track' ? " AND placement_method = 'unassigned'" : ''}`)
        .run(at.latitude, at.longitude, method, at.dayId ?? null, at.stopId ?? null, tripId, photoId).changes === 0) return undefined;
      return metadataFromRow(one.get(tripId, photoId) as ListedRow);
    },
    close() { db.close(); },
  };
}
