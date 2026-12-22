import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { GarageAdminService } from '../garage-api.ts';
import type { GarageFuelVolumeUnit, TripGarageVehicleStore } from './garage-vehicle-store.ts';
import { toMetricGarageFuelInputs } from '../garage-fuel-conversion.ts';
import type { TripStore } from './store.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 16 * 1024) throw new RangeError('Garage vehicle request is too large.');
    chunks.push(buffer);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new TypeError('Garage vehicle request must contain valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Garage vehicle request must contain valid JSON.');
  return value as Record<string, unknown>;
}
function carDetails(result: Record<string, unknown>): Record<string, unknown> {
  const car = result.car;
  return car && typeof car === 'object' && !Array.isArray(car) ? car as Record<string, unknown> : result;
}
// What a trip shows of the car. Garage's record also holds its VIN, plate, policy and prices, which people the trip is shared with must not get.
function shownCar(car: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(['id', 'year', 'make', 'model', 'nickname', 'odometer'].flatMap(key =>
    typeof car[key] === 'string' ? [[key, (car[key] as string).slice(0, 200)]] : typeof car[key] === 'number' ? [[key, car[key]]] : []));
}
function carLabel(car: Record<string, unknown>, carId: string): string {
  const parts = [car.year, car.make, car.model].filter(v => typeof v === 'string' || typeof v === 'number').map(String);
  return (parts.join(' ').trim() || (typeof car.name === 'string' ? car.name : '') || carId).slice(0, 200);
}

/** Links a trip to a Garage car without copying or mutating Garage-owned records. */
export async function handleTripGarageVehicleApi(
  req: IncomingMessage, res: ServerResponse, links?: TripGarageVehicleStore, trips?: TripStore, garage?: GarageAdminService,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = /^\/api\/trips\/([^/]+)\/garage-vehicle(?:\/(fuel-summary))?$/.exec(url.pathname);
  if (!match) return false;
  if (!links || !trips) { send(res, 503, { error: tl('Trip Garage vehicle integration is unavailable.') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { send(res, 400, { error: tl('Invalid Garage vehicle selection.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  const isFuel = match[2] === 'fuel-summary';
  try {
    if (!isFuel && req.method === 'GET') {
      const link = links.get(tripId);
      if (!link) { send(res, 200, { linked: false, declined: links.declined(tripId) }); return true; }
      if (!garage) { send(res, 200, { linked: true, available: false, ...link, car: null }); return true; }
      try {
        const result = await garage.car(link.carId);
        send(res, 200, { linked: true, available: true, ...link, car: shownCar(carDetails(result)) });
      } catch { send(res, 200, { linked: true, available: false, ...link, car: null }); }
      return true;
    }
    if (!isFuel && req.method === 'PUT') {
      if (!garage) { send(res, 503, { error: tl('Garage connection is unavailable.') }); return true; }
      const body = await readBody(req);
      const carId = body.carId;
      const distanceUnit = body.distanceUnit;
      const volumeUnit = body.volumeUnit ?? (distanceUnit === 'km' ? 'L' : null);
      if (typeof carId !== 'string' || !carId.trim() || carId.length > 100) { send(res, 400, { error: tl('Garage car ID is required.') }); return true; }
      if (distanceUnit !== 'km' && distanceUnit !== 'mi') { send(res, 400, { error: tl('Garage distance unit must be km or mi.') }); return true; }
      if ((distanceUnit === 'km' && volumeUnit !== 'L') || (distanceUnit === 'mi' && volumeUnit !== 'us_gal' && volumeUnit !== 'imp_gal')) {
        send(res, 400, { error: tl('Garage volume unit must match the distance unit; select US or Imperial gallons for miles.') }); return true;
      }
      let result: Record<string, unknown>;
      try { result = await garage.car(carId.trim()); }
      catch { send(res, 503, { error: tl('Garage car could not be verified.') }); return true; }
      const car = carDetails(result);
      const link = links.set(tripId, carId.trim(), carLabel(car, carId.trim()), distanceUnit, volumeUnit as GarageFuelVolumeUnit);
      send(res, 200, { linked: true, available: true, ...link, car: shownCar(car) });
      return true;
    }
    if (!isFuel && req.method === 'DELETE') {
      links.delete(tripId); send(res, 200, { linked: false, declined: true }); return true;
    }
    if (isFuel && req.method === 'GET') {
      const link = links.get(tripId);
      if (!link) { send(res, 404, { error: tl('Garage vehicle is not linked to this trip.') }); return true; }
      if (!garage) { send(res, 503, { error: tl('Garage connection is unavailable.') }); return true; }
      if (!link.volumeUnit) { send(res, 409, { error: tl('Garage volume unit must be selected for mile-based vehicles.') }); return true; }
      const summary = await garage.fuelSummary(link.carId, link.distanceUnit);
      send(res, 200, { ...summary, metricInputs: toMetricGarageFuelInputs(summary, link.volumeUnit), volumeUnit: link.volumeUnit }); return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    const status = error instanceof RangeError || error instanceof TypeError ? 400 : 503;
    send(res, status, { error: error instanceof Error ? error.message : tl('Garage vehicle request failed.') });
  }
  return true;
}
