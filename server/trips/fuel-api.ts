import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { estimateFuel } from './fuel.ts';
import type { TripStore } from './store.ts';
import type { GarageAdminService } from '../garage-api.ts';
import type { GarageFuelSummary } from '../garage-fuel.ts';
import type { TripGarageVehicleStore } from './garage-vehicle-store.ts';
import { toMetricGarageFuelInputs } from '../garage-fuel-conversion.ts';

const MAX_BODY_BYTES = 1024 * 1024;

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(415, tl('Content-Type must be application/json'));
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      continue;
    }
    if (!tooLarge) chunks.push(buffer);
  }
  if (tooLarge) throw new RequestError(413, tl('Request body is too large'));
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestError(400, tl('Invalid JSON request body'));
  }
}

function parseFuelInputs(value: unknown): { consumptionLitresPer100Km?: number; fuelPricePerLitre?: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new RequestError(400, tl('Validation failed'));
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => key !== 'consumptionLitresPer100Km' && key !== 'fuelPricePerLitre')) {
    throw new RequestError(400, tl('Validation failed'));
  }
  const result: { consumptionLitresPer100Km?: number; fuelPricePerLitre?: number } = {};
  if (body.consumptionLitresPer100Km !== undefined) {
    const consumption = body.consumptionLitresPer100Km;
    if (typeof consumption !== 'number' || !Number.isFinite(consumption) || consumption <= 0) throw new RequestError(400, tl('Validation failed'));
    result.consumptionLitresPer100Km = consumption;
  }
  if (body.fuelPricePerLitre !== undefined) {
    const price = body.fuelPricePerLitre;
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw new RequestError(400, tl('Validation failed'));
    result.fuelPricePerLitre = price;
  }
  return result;
}

/** Estimate fuel from the saved route-leg distance and user-supplied vehicle/fuel figures. */
export async function handleTripFuelApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  garageVehicles?: TripGarageVehicleStore,
  garage?: GarageAdminService,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  if (parts.length !== 2 || parts[1] !== 'fuel-estimate') return false;

  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }
  let tripId: string;
  try { tripId = decodeURIComponent(parts[0]); }
  catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }
  if (!store.get(tripId)) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'POST' });
    return true;
  }

  try {
    const overrides = parseFuelInputs(await readJsonBody(req));
    const routeLegs = store.listDays(tripId).flatMap(day => store.listRouteLegs(day.id));
    if (!routeLegs.length) {
      sendJson(res, 422, { error: tl('Route estimates are not available for this trip yet. Calculate route estimates first.') });
      return true;
    }
    let consumptionLitresPer100Km = overrides.consumptionLitresPer100Km;
    let fuelPricePerLitre = overrides.fuelPricePerLitre;
    let garageSource: { carId: string; volumeUnit: string; fuelGrade?: string; fillupRecordIds: string[] } | undefined;
    if (consumptionLitresPer100Km === undefined || fuelPricePerLitre === undefined) {
      const link = garageVehicles?.get(tripId);
      if (!link) throw new RequestError(422, tl('Provide both fuel values manually or link a Garage car.'));
      if (!garage) throw new RequestError(503, tl('Garage connection is unavailable.'));
      if (!link.volumeUnit) throw new RequestError(422, tl('Garage volume unit must be selected for mile-based vehicles.'));
      let summary: GarageFuelSummary;
      try { summary = await garage.fuelSummary(link.carId, link.distanceUnit); }
      catch { throw new RequestError(503, tl('Garage fuel history is unavailable.')); }
      let metric;
      try { metric = toMetricGarageFuelInputs(summary, link.volumeUnit); }
      catch { throw new RequestError(422, tl('Garage fuel units do not match the selected vehicle settings.')); }
      if (consumptionLitresPer100Km === undefined) consumptionLitresPer100Km = metric.consumptionLitresPer100Km ?? undefined;
      if (fuelPricePerLitre === undefined) fuelPricePerLitre = metric.fuelPricePerLitre ?? undefined;
      garageSource = { carId: link.carId, volumeUnit: link.volumeUnit, ...(metric.fuelGrade ? { fuelGrade: metric.fuelGrade } : {}), fillupRecordIds: metric.fillupRecordIds };
    }
    if (consumptionLitresPer100Km === undefined || fuelPricePerLitre === undefined) {
      throw new RequestError(422, tl('Garage fuel history does not contain enough data; provide missing values manually.'));
    }
    const distanceMetres = routeLegs.reduce((total, leg) => total + leg.distanceMetres, 0);
    const estimate = estimateFuel({ distanceMetres, consumptionLitresPer100Km, fuelPricePerLitre });
    sendJson(res, 200, {
      fuelEstimate: {
        ...estimate,
        distanceMetres,
        routeLegCount: routeLegs.length,
        consumptionLitresPer100Km,
        fuelPricePerLitre,
        consumptionSource: overrides.consumptionLitresPer100Km === undefined ? 'garage' : 'manual',
        fuelPriceSource: overrides.fuelPricePerLitre === undefined ? 'garage' : 'manual',
        ...(garageSource ? { garageSource } : {}),
      },
    });
    return true;
  } catch (error) {
    if (error instanceof RequestError) {
      sendJson(res, error.status, { error: error.message });
      return true;
    }
    if (error instanceof RangeError || error instanceof TypeError) {
      sendJson(res, 400, { error: tl('Validation failed') });
      return true;
    }
    throw error;
  }
}
