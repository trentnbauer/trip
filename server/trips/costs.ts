import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tl } from '../../lib/i18n.ts';
import type { TripStore } from './store.ts';

export const COST_CATEGORIES = ['fuel', 'food', 'accommodation', 'entry', 'other'] as const;
export type CostCategory = typeof COST_CATEGORIES[number];
/** Money spent on a trip, in the person's own currency (Trip only shows their currency symbol next to it). */
export interface TripCost { id: string; tripId: string; dayId?: string; category: CostCategory; amount: number; note?: string; createdAt: string }
export interface CostInput { dayId?: string; category: CostCategory; amount: number; note?: string }
export interface TripCostStore {
  list(tripId: string): TripCost[];
  create(tripId: string, input: CostInput): TripCost;
  delete(tripId: string, costId: string): boolean;
  close(): void;
}
type CostRow = { id: string; trip_id: string; day_id: string | null; category: CostCategory; amount: number; note: string | null; created_at: string };
const fromRow = (row: CostRow): TripCost => ({ id: row.id, tripId: row.trip_id, ...(row.day_id ? { dayId: row.day_id } : {}),
  category: row.category, amount: row.amount, ...(row.note ? { note: row.note } : {}), createdAt: row.created_at });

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
  } catch (error) { db.close(); throw error; }
  const get = db.prepare('SELECT * FROM trip_costs WHERE trip_id = ? AND id = ?');
  const list = db.prepare('SELECT * FROM trip_costs WHERE trip_id = ? ORDER BY created_at, id');
  const insert = db.prepare('INSERT INTO trip_costs (id, trip_id, day_id, category, amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM trip_costs WHERE trip_id = ? AND id = ?');
  return {
    list(tripId) { return (list.all(tripId) as CostRow[]).map(fromRow); },
    create(tripId, input) {
      const id = randomUUID();
      insert.run(id, tripId, input.dayId ?? null, input.category, input.amount, input.note ?? null, new Date().toISOString());
      return fromRow(get.get(tripId, id) as CostRow);
    },
    delete(tripId, costId) { return remove.run(tripId, costId).changes > 0; },
    close() { db.close(); },
  };
}

/** A cost from the network: a plain object with a known category, an amount in cents precision, and an optional day and note. */
export function parseCostInput(value: unknown): CostInput {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError(tl('Request body must be a plain JSON object.'));
  const { dayId, category, amount, note, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) throw new TypeError(tl('Unknown field: {field}.', { field: Object.keys(rest)[0] }));
  if (!COST_CATEGORIES.includes(category as CostCategory)) throw new TypeError(tl('Choose fuel, food, accommodation, entry or other.'));
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 10_000_000) throw new TypeError(tl('Enter an amount between 0 and 10,000,000.'));
  if (dayId !== undefined && (typeof dayId !== 'string' || !dayId)) throw new TypeError(tl('Choose a day of this trip.'));
  if (note !== undefined && (typeof note !== 'string' || note.length > 200)) throw new TypeError(tl('Keep the note under 200 characters.'));
  return { category: category as CostCategory, amount: Math.round(amount * 100) / 100, ...(dayId ? { dayId } : {}), ...(typeof note === 'string' && note.trim() ? { note: note.trim() } : {}) };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** GET and POST /api/trips/:id/costs, DELETE /api/trips/:id/costs/:costId. Runs after sign-in and the trip access check. */
export async function handleTripCostApi(req: IncomingMessage, res: ServerResponse, costs?: TripCostStore, trips?: TripStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/costs(?:\/([^/]+))?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (!costs || !trips) { send(res, 503, { error: tl('Trip costs are unavailable.') }); return true; }
  let tripId: string, costId: string | undefined;
  try { tripId = decodeURIComponent(match[1]); costId = match[2] ? decodeURIComponent(match[2]) : undefined; }
  catch { send(res, 400, { error: tl('Invalid cost address.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  if (!costId && req.method === 'GET') { send(res, 200, costs.list(tripId)); return true; }
  if (!costId && req.method === 'POST') {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 4096) { send(res, 413, { error: tl('Request is too large.') }); return true; } }
    let input: CostInput;
    try { input = parseCostInput(JSON.parse(text)); }
    catch (error) { send(res, 400, { error: error instanceof SyntaxError ? tl('Request must contain valid JSON.') : (error as Error).message }); return true; }
    if (input.dayId && !trips.getDay(tripId, input.dayId)) { send(res, 400, { error: tl('Choose a day of this trip.') }); return true; }
    send(res, 201, costs.create(tripId, input)); return true;
  }
  if (costId && req.method === 'DELETE') {
    if (!costs.delete(tripId, costId)) { send(res, 404, { error: tl('Cost not found.') }); return true; }
    send(res, 200, { deleted: true }); return true;
  }
  send(res, 405, { error: tl('Method not allowed.') });
  return true;
}
