import type { IncomingMessage, ServerResponse } from 'node:http';
import { GarageError, type GarageFuelInput, type GarageKeyInfo } from './garage.ts';
import type { GarageFuelSummary } from './garage-fuel.ts';
import { garageTankLitres, toMetricGarageFuelInputs } from './garage-fuel-conversion.ts';
import type { GarageFuelVolumeUnit } from './trips/garage-vehicle-store.ts';

export interface GarageAdminService {
  status(): Record<string, unknown>;
  cars(): Promise<unknown[]>;
  car(id: string): Promise<Record<string, unknown>>;
  fuelSummary(id: string, units: 'km' | 'mi'): Promise<GarageFuelSummary>;
  addFuel(id: string, fill: GarageFuelInput): Promise<Record<string, unknown>>;
  addOdometer(id: string, odometer: number): Promise<Record<string, unknown>>;
  test(): Promise<{ ok: boolean; cars: number; ms: number; error?: string; key?: GarageKeyInfo }>;
  me?(): Promise<GarageKeyInfo | null>;
}
function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Admin-only routes; app-level authentication/role checks run before this handler. */
export async function handleGarageAdminApi(req: IncomingMessage, res: ServerResponse, service?: GarageAdminService): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '');
  if (!path.startsWith('/api/admin/garage')) return false;
  if (!service) { send(res, 503, { error: 'Garage integration is unavailable.' }); return true; }
  try {
    if (path === '/api/admin/garage/status' && req.method === 'GET') { send(res, 200, service.status()); return true; }
    if (path === '/api/admin/garage/test' && req.method === 'POST') { send(res, 200, await service.test()); return true; }
    if (path === '/api/admin/garage/cars' && req.method === 'GET') { send(res, 200, { cars: await service.cars() }); return true; }
    // Older Garage versions don't say which units they record in, so callers supply them.
    const fuel = /^\/api\/admin\/garage\/cars\/([^/]+)\/fuel-summary$/.exec(path);
    if (fuel && req.method === 'GET') {
      let id: string;
      try { id = decodeURIComponent(fuel[1]); } catch { send(res, 400, { error: 'Invalid Garage car ID.' }); return true; }
      const units = url.searchParams.get('units');
      if (units !== 'km' && units !== 'mi') { send(res, 400, { error: 'Garage distance units must be km or mi.' }); return true; }
      send(res, 200, await service.fuelSummary(id, units)); return true;
    }
    const car = /^\/api\/admin\/garage\/cars\/([^/]+)$/.exec(path);
    if (car && req.method === 'GET') {
      let id: string;
      try { id = decodeURIComponent(car[1]); } catch { send(res, 400, { error: 'Invalid Garage car ID.' }); return true; }
      send(res, 200, await service.car(id)); return true;
    }
    send(res, 404, { error: 'Not found.' });
  } catch (error) {
    // 503, not 502: Cloudflare swaps a 502's body for its own page, so the reason would never reach the app.
    const status = error instanceof GarageError && error.status === 404 ? 404 : 503;
    send(res, status, { error: error instanceof Error ? error.message : 'Garage request failed.' });
  }
  return true;
}

/**
 * GET /api/garage/vehicles?units=km|mi&volume=L|us_gal|imp_gal, for anyone signed in: the Garage cars with the
 * fuel economy from their fill-ups and the tank size from their specs, so people can add them to their vehicles. The caller says which units Garage records
 * in: GET /api/garage/units answers { units: 'km' | 'mi' | null }, null when Garage is too old to say. A car whose fill-ups can't be read is listed without an economy.
 */
export async function handleGarageVehiclesApi(req: IncomingMessage, res: ServerResponse, service?: GarageAdminService): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/api/garage/vehicles' && url.pathname !== '/api/garage/units') return false;
  if (req.method !== 'GET') { send(res, 405, { error: 'Method not allowed.' }); return true; }
  if (url.pathname === '/api/garage/units') { send(res, 200, { units: (await service?.me?.())?.units ?? null }); return true; }
  if (!service) { send(res, 503, { error: 'Garage isn\'t connected. An admin can connect it in Admin settings.' }); return true; }
  const units = url.searchParams.get('units'), volume = url.searchParams.get('volume');
  if ((units !== 'km' || volume !== 'L') && (units !== 'mi' || (volume !== 'us_gal' && volume !== 'imp_gal'))) {
    send(res, 400, { error: 'Choose kilometres and litres, or miles and US or UK gallons.' }); return true;
  }
  try {
    const cars = (await service.cars()).filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && (typeof (c as any).id === 'string' || typeof (c as any).id === 'number'));
    const vehicles = await Promise.all(cars.slice(0, 50).map(async car => {
      const id = String(car.id), label = garageCarLabel(car, id), tankLitres = garageTankLitres(car, volume as GarageFuelVolumeUnit);
      try {
        const metric = toMetricGarageFuelInputs(await service.fuelSummary(id, units), volume as GarageFuelVolumeUnit);
        return { id, label, consumptionLitresPer100Km: metric.consumptionLitresPer100Km, tankLitres };
      } catch { return { id, label, consumptionLitresPer100Km: null, tankLitres }; }
    }));
    send(res, 200, { vehicles });
  } catch (error) {
    send(res, 503, { error: error instanceof Error ? error.message : 'Garage request failed.' });
  }
  return true;
}
export function garageCarLabel(car: Record<string, unknown>, id: string): string {
  const parts = [car.year, car.make, car.model].filter(v => typeof v === 'string' || typeof v === 'number').map(String);
  return (parts.join(' ').trim() || (typeof car.name === 'string' ? car.name : '') || id).slice(0, 200);
}
