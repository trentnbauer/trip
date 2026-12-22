import { DatabaseSync } from 'node:sqlite';

export type GarageFuelVolumeUnit = 'L' | 'us_gal' | 'imp_gal';
export interface TripGarageVehicle {
  tripId: string;
  carId: string;
  carLabel: string;
  distanceUnit: 'km' | 'mi';
  volumeUnit: GarageFuelVolumeUnit | null;
  linkedAt: string;
  updatedAt: string;
}
export interface TripGarageVehicleStore {
  get(tripId: string): TripGarageVehicle | undefined;
  /** Each linked trip's car, by trip ID. */
  cars(): Record<string, { id: string; label: string }>;
  set(tripId: string, carId: string, carLabel: string, distanceUnit: 'km' | 'mi', volumeUnit: GarageFuelVolumeUnit): TripGarageVehicle;
  /** Unlinks the car and remembers that the trip goes without one, so the person's default car isn't linked again. */
  delete(tripId: string): boolean;
  declined(tripId: string): boolean;
  close(): void;
}
type Row = { trip_id: string; car_id: string; car_label: string; distance_unit: 'km' | 'mi'; volume_unit: GarageFuelVolumeUnit | null; linked_at: string; updated_at: string };
const fromRow = (row: Row): TripGarageVehicle => ({
  tripId: row.trip_id, carId: row.car_id, carLabel: row.car_label,
  distanceUnit: row.distance_unit, volumeUnit: row.volume_unit, linkedAt: row.linked_at, updatedAt: row.updated_at,
});

/** Stores only a Garage car reference and explicit units; Garage remains the source of vehicle records. */
export function openTripGarageVehicleStore(databasePath: string): TripGarageVehicleStore {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS trip_garage_vehicles (
        trip_id TEXT PRIMARY KEY NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        car_id TEXT NOT NULL CHECK (length(car_id) BETWEEN 1 AND 100),
        car_label TEXT NOT NULL CHECK (length(car_label) BETWEEN 1 AND 200),
        distance_unit TEXT NOT NULL CHECK (distance_unit IN ('km', 'mi')),
        volume_unit TEXT,
        linked_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trip_garage_declined (trip_id TEXT PRIMARY KEY NOT NULL REFERENCES trips(id) ON DELETE CASCADE);`);
    const columns = db.prepare('PRAGMA table_info(trip_garage_vehicles)').all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === 'volume_unit')) {
      db.exec('ALTER TABLE trip_garage_vehicles ADD COLUMN volume_unit TEXT');
      db.exec("UPDATE trip_garage_vehicles SET volume_unit = 'L' WHERE distance_unit = 'km'");
    }
  } catch (error) { db.close(); throw error; }
  const select = db.prepare('SELECT * FROM trip_garage_vehicles WHERE trip_id = ?');
  const all = db.prepare('SELECT * FROM trip_garage_vehicles');
  const upsert = db.prepare(`INSERT INTO trip_garage_vehicles (trip_id, car_id, car_label, distance_unit, volume_unit, linked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(trip_id) DO UPDATE SET
    car_id = excluded.car_id, car_label = excluded.car_label, distance_unit = excluded.distance_unit,
    volume_unit = excluded.volume_unit, updated_at = excluded.updated_at`);
  const remove = db.prepare('DELETE FROM trip_garage_vehicles WHERE trip_id = ?');
  const decline = db.prepare('INSERT OR IGNORE INTO trip_garage_declined (trip_id) VALUES (?)');
  const accept = db.prepare('DELETE FROM trip_garage_declined WHERE trip_id = ?');
  const isDeclined = db.prepare('SELECT 1 FROM trip_garage_declined WHERE trip_id = ?');
  return {
    get(tripId) { const row = select.get(tripId) as Row | undefined; return row ? fromRow(row) : undefined; },
    cars() { return Object.fromEntries((all.all() as Row[]).map(row => [row.trip_id, { id: row.car_id, label: row.car_label }])); },
    set(tripId, carId, carLabel, distanceUnit, volumeUnit) {
      if ((distanceUnit === 'km' && volumeUnit !== 'L') || (distanceUnit === 'mi' && volumeUnit !== 'us_gal' && volumeUnit !== 'imp_gal')) {
        throw new RangeError('Garage volume unit does not match its distance unit.');
      }
      const now = new Date().toISOString(), existing = select.get(tripId) as Row | undefined;
      upsert.run(tripId, carId, carLabel, distanceUnit, volumeUnit, existing?.linked_at ?? now, now);
      accept.run(tripId);
      return fromRow(select.get(tripId) as Row);
    },
    delete(tripId) { decline.run(tripId); return remove.run(tripId).changes > 0; },
    declined(tripId) { return isDeclined.get(tripId) !== undefined; },
    close() { db.close(); },
  };
}
