import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tl } from '../../lib/i18n.ts';
import { takeClientId } from './client-id.ts';
import type { TripStore } from './store.ts';

export const COST_CATEGORIES = ['fuel', 'food', 'accommodation', 'entry', 'other'] as const;
export type CostCategory = typeof COST_CATEGORIES[number];
export const FILL_UNITS = ['km:L', 'mi:us_gal', 'mi:imp_gal'] as const;
/** What was read at the pump, in the units it was read in. */
export interface FillUp { date: string; odometer: number; volume: number; units: typeof FILL_UNITS[number]; full: boolean }
/** Money spent on a trip, in the person's own currency (Trip only shows their currency symbol next to it). */
export interface TripCost { id: string; tripId: string; dayId?: string; stopId?: string; category: CostCategory; amount: number; note?: string; createdAt: string; fillUp?: FillUp; /** The Garage car this fill-up was sent to. */ garageCarId?: string }
export interface CostInput { dayId?: string; stopId?: string; category: CostCategory; amount: number; note?: string; fillUp?: FillUp }
export interface TripCostStore {
  list(tripId: string): TripCost[];
  /** With an id, throws if another trip's cost has it. */
  create(tripId: string, input: CostInput, id?: string): TripCost;
  update(tripId: string, costId: string, input: CostInput): TripCost | undefined;
  delete(tripId: string, costId: string): boolean;
  markSent(tripId: string, costId: string, garageCarId: string): void;
  close(): void;
}
type CostRow = { id: string; trip_id: string; day_id: string | null; stop_id: string | null; category: CostCategory; amount: number; note: string | null; created_at: string; fill_json: string | null; garage_car_id: string | null };
const fromRow = (row: CostRow): TripCost => ({ id: row.id, tripId: row.trip_id, ...(row.day_id ? { dayId: row.day_id } : {}), ...(row.stop_id ? { stopId: row.stop_id } : {}),
  category: row.category, amount: row.amount, ...(row.note ? { note: row.note } : {}), createdAt: row.created_at,
  ...(row.fill_json ? { fillUp: JSON.parse(row.fill_json) as FillUp } : {}), ...(row.garage_car_id ? { garageCarId: row.garage_car_id } : {}) });

/** Stores costs in Trip's existing SQLite database, so normal backups include them. */
export function openTripCostStore(databasePath: string): TripCostStore {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS trip_costs (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        day_id TEXT REFERENCES trip_days(id) ON DELETE SET NULL,
        category TEXT NOT NULL CHECK (category IN ('fuel', 'food', 'accommodation', 'entry', 'other')),
        amount REAL NOT NULL CHECK (amount >= 0 AND amount <= 10000000),
        note TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trip_costs_trip_idx ON trip_costs(trip_id, created_at);`);
    const columns = db.prepare('PRAGMA table_info(trip_costs)').all() as { name: string }[];
    if (!columns.some(c => c.name === 'fill_json')) db.exec('ALTER TABLE trip_costs ADD COLUMN fill_json TEXT; ALTER TABLE trip_costs ADD COLUMN garage_car_id TEXT;');
    if (!columns.some(c => c.name === 'stop_id')) db.exec('ALTER TABLE trip_costs ADD COLUMN stop_id TEXT REFERENCES stops(id) ON DELETE SET NULL;');
  } catch (error) { db.close(); throw error; }
  const get = db.prepare('SELECT * FROM trip_costs WHERE trip_id = ? AND id = ?');
  const list = db.prepare('SELECT * FROM trip_costs WHERE trip_id = ? ORDER BY created_at, id');
  const insert = db.prepare('INSERT INTO trip_costs (id, trip_id, day_id, category, amount, note, created_at, fill_json, stop_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const update = db.prepare('UPDATE trip_costs SET day_id = ?, category = ?, amount = ?, note = ?, fill_json = ?, stop_id = ? WHERE trip_id = ? AND id = ?');
  const sent = db.prepare('UPDATE trip_costs SET garage_car_id = ? WHERE trip_id = ? AND id = ?');
  const remove = db.prepare('DELETE FROM trip_costs WHERE trip_id = ? AND id = ?');
  return {
    list(tripId) { return (list.all(tripId) as CostRow[]).map(fromRow); },
    create(tripId, input, id = randomUUID()) {
      const added = insert.run(id, tripId, input.dayId ?? null, input.category, input.amount, input.note ?? null, new Date().toISOString(), input.fillUp ? JSON.stringify(input.fillUp) : null, input.stopId ?? null);
      if (!added.changes) throw new RangeError(tl('This id is already in use.'));
      return fromRow(get.get(tripId, id) as CostRow);
    },
    // garage_car_id stays: a fill-up already in Garage must not be sent there twice.
    update(tripId, costId, input) {
      update.run(input.dayId ?? null, input.category, input.amount, input.note ?? null, input.fillUp ? JSON.stringify(input.fillUp) : null, input.stopId ?? null, tripId, costId);
      const row = get.get(tripId, costId) as CostRow | undefined;
      return row && fromRow(row);
    },
    delete(tripId, costId) { return remove.run(tripId, costId).changes > 0; },
    markSent(tripId, costId, garageCarId) { sent.run(garageCarId, tripId, costId); },
    close() { db.close(); },
  };
}

function parseFillUp(value: unknown): FillUp {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(tl('Enter the fill-up\'s date, odometer and volume.'));
  const { date, odometer, volume, units, full, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) throw new TypeError(tl('Unknown field: {field}.', { field: Object.keys(rest)[0] }));
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').toJSON()?.slice(0, 10) !== date) throw new TypeError(tl('Enter the fill-up\'s date.'));
  if (typeof odometer !== 'number' || !(odometer > 0 && odometer < 1e7)) throw new TypeError(tl('Enter the odometer reading at the pump.'));
  if (typeof volume !== 'number' || !(volume > 0 && volume < 1e4)) throw new TypeError(tl('Enter how much fuel was added.'));
  if (!FILL_UNITS.includes(units as FillUp['units'])) throw new TypeError(tl('Choose kilometres and litres, or miles and US or UK gallons.'));
  if (typeof full !== 'boolean') throw new TypeError(tl('Say whether the tank was filled to the top.'));
  return { date, odometer, volume, units: units as FillUp['units'], full };
}

/** A cost from the network: a plain object with a known category, an amount in cents precision, and an optional day, stop of that day, and note. */
export function parseCostInput(value: unknown): CostInput {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError(tl('Request body must be a plain JSON object.'));
  const { dayId, stopId, category, amount, note, fillUp, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) throw new TypeError(tl('Unknown field: {field}.', { field: Object.keys(rest)[0] }));
  if (!COST_CATEGORIES.includes(category as CostCategory)) throw new TypeError(tl('Choose fuel, food, accommodation, entry or other.'));
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 10_000_000) throw new TypeError(tl('Enter an amount between 0 and 10,000,000.'));
  if (dayId !== undefined && (typeof dayId !== 'string' || !dayId)) throw new TypeError(tl('Choose a day of this trip.'));
  if (stopId !== undefined && (typeof stopId !== 'string' || !stopId || !dayId)) throw new TypeError(tl('Choose a stop of that day.'));
  if (note !== undefined && (typeof note !== 'string' || note.length > 200)) throw new TypeError(tl('Keep the note under 200 characters.'));
  if (fillUp !== undefined && category !== 'fuel') throw new TypeError(tl('Only a fuel cost can be a fill-up.'));
  return { ...(fillUp !== undefined ? { fillUp: parseFillUp(fillUp) } : {}), category: category as CostCategory, amount: Math.round(amount * 100) / 100, ...(dayId ? { dayId } : {}), ...(stopId ? { stopId } : {}), ...(typeof note === 'string' && note.trim() ? { note: note.trim() } : {}) };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** GET and POST /api/trips/:id/costs, PUT and DELETE /api/trips/:id/costs/:costId. Runs after sign-in and the trip access check. */
export async function handleTripCostApi(req: IncomingMessage, res: ServerResponse, costs?: TripCostStore, trips?: TripStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/costs(?:\/([^/]+))?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (!costs || !trips) { send(res, 503, { error: tl('Trip costs are unavailable.') }); return true; }
  let tripId: string, costId: string | undefined;
  try { tripId = decodeURIComponent(match[1]); costId = match[2] ? decodeURIComponent(match[2]) : undefined; }
  catch { send(res, 400, { error: tl('Invalid cost address.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  if (!costId && req.method === 'GET') { send(res, 200, costs.list(tripId)); return true; }
  if (costId ? req.method === 'PUT' : req.method === 'POST') {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 4096) { send(res, 413, { error: tl('Request is too large.') }); return true; } }
    let input: CostInput, newId: string | undefined;
    try { const body: unknown = JSON.parse(text); if (!costId) newId = takeClientId(body); input = parseCostInput(body); }
    catch (error) { send(res, 400, { error: error instanceof SyntaxError ? tl('Request must contain valid JSON.') : (error as Error).message }); return true; }
    if (input.dayId && !trips.getDay(tripId, input.dayId)) { send(res, 400, { error: tl('Choose a day of this trip.') }); return true; }
    if (input.stopId && !trips.listDayStops(input.dayId!).some(item => item.stop.id === input.stopId)) { send(res, 400, { error: tl('Choose a stop of that day.') }); return true; }
    if (!costId) {
      const again = newId && costs.update(tripId, newId, input);
      if (again) { send(res, 200, again); return true; }
      try { send(res, 201, costs.create(tripId, input, newId)); }
      catch (error) { if (!(error instanceof RangeError)) throw error; send(res, 409, { error: error.message }); }
      return true;
    }
    const changed = costs.update(tripId, costId, input);
    if (changed) send(res, 200, changed); else send(res, 404, { error: tl('Cost not found.') });
    return true;
  }
  if (costId && req.method === 'DELETE') {
    if (!costs.delete(tripId, costId)) { send(res, 404, { error: tl('Cost not found.') }); return true; }
    send(res, 200, { deleted: true }); return true;
  }
  send(res, 405, { error: tl('Method not allowed.') });
  return true;
}
