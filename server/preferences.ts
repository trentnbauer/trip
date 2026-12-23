import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../lib/i18n.ts';
import { parseStopCreate } from './trips/stop-validation.ts';
import type { AppUser, TripStore } from './trips/store.ts';

const MAX_BODY_BYTES = 512 * 1024;

type Check = (value: unknown) => boolean;
const text = (max: number): Check => value => typeof value === 'string' && value.length <= max;
const number = (min: number, max: number): Check => value => typeof value === 'number' && value >= min && value <= max;
const oneOf = (...values: unknown[]): Check => value => values.includes(value);
const optional = (check: Check): Check => value => value === undefined || value === '' || check(value);
const time: Check = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const ok: Check = () => true;
const isBoolean: Check = value => typeof value === 'boolean';
const list = (max: number, check: Check): Check => value => Array.isArray(value) && value.length <= max && value.every(check);
/** A plain object with these fields and no others. */
const object = (fields: Record<string, Check>): Check => value =>
  !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, check]) => check((value as Record<string, unknown>)[key]));

const amount = optional(number(0, 1e7));
/** The settings that follow a person to every device, as web/app.js holds them (ACCOUNT_PREFS there). */
const PREFERENCES: Record<string, Check> = {
  distance: oneOf('km', 'mi'), currency: text(8), accent: value => value === '' || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)),
  fuelPrice: amount, dueMargin: number(0, 5000),
  dayStart: time, lunchStart: time, lunchEnd: time, dinnerStart: time, dinnerEnd: time,
  visitMinutes: number(0, 1440), photoMinutes: number(0, 1440), maxDrivingHours: number(0.5, 24), maxLegHours: optional(number(0, 24)),
  sealed: isBoolean, avoidTolls: isBoolean,
  garageUnits: oneOf('km:L', 'mi:us_gal', 'mi:imp_gal'),
  home: value => value === null || object({ label: text(500), latitude: number(-90, 90), longitude: number(-180, 180), providerPlaceId: optional(text(500)) })(value),
  vehicles: list(100, object({
    id: value => text(100)(value) && value !== '', name: text(300), garageId: optional(text(300)),
    unit: oneOf('l100', 'mpg_us', 'mpg_uk', 'kwh100', 'mi_kwh'), economy: amount, townEconomy: amount, highwayEconomy: amount,
    tankLitres: amount, rangeKm: amount, roads: optional(oneOf('any', 'sealed_preferred', 'sealed_only')), offRoad: optional(isBoolean),
  })),
  packingLists: list(100, object({ name: text(80), items: list(1000, text(240)) })),
  // Places kept for another trip: a stop's fields under the place's id.
  savedPlaces: list(200, value => object({ id: v => text(500)(v) && v !== '', name: ok, category: ok, durationMinutes: ok, location: ok, description: ok, details: ok })(value) && parseStopCreate(value).ok),
  packingHidden: list(3, oneOf('camping', 'photography', 'weekend')),
};

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  return true;
}

/** GET and PATCH /api/me/preferences: the signed-in person's own settings, saved one key at a time so two devices don't undo each other. */
export async function handlePreferencesApi(req: IncomingMessage, res: ServerResponse, store?: Pick<TripStore, 'getUserPreferences' | 'saveUserPreferences'>, user?: AppUser): Promise<boolean> {
  if ((req.url ?? '/').split('?')[0] !== '/api/me/preferences') return false;
  if (!store || !user) return send(res, 409, { error: tl('Settings are saved to an account only when sign-in is on.') });
  if (req.method === 'GET') return send(res, 200, { preferences: store.getUserPreferences(user.id) });
  if (req.method !== 'PATCH') return send(res, 405, { error: tl('Method not allowed') });
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return send(res, 415, { error: tl('Content-Type must be application/json') });
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size <= MAX_BODY_BYTES) chunks.push(Buffer.from(chunk)); }
  if (size > MAX_BODY_BYTES) return send(res, 413, { error: tl('Request body is too large') });
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: tl('Invalid JSON request body') }); }
  if (!body || !Object.keys(body).length || !object(Object.fromEntries(Object.entries(PREFERENCES).map(([key, check]) => [key, value => value === undefined || check(value)])))(body)) {
    return send(res, 400, { error: tl('This setting couldn’t be saved to your account, so it stays on this device.') });
  }
  store.saveUserPreferences(user.id, body as Record<string, unknown>);
  return send(res, 200, { ok: true });
}
