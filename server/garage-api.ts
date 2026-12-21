import type { IncomingMessage, ServerResponse } from 'node:http';
import { GarageError } from './garage.ts';
import type { GarageFuelSummary } from './garage-fuel.ts';

export interface GarageAdminService {
  status(): Record<string, unknown>;
  cars(): Promise<unknown[]>;
  car(id: string): Promise<Record<string, unknown>>;
  fuelSummary(id: string, units: 'km' | 'mi'): Promise<GarageFuelSummary>;
  test(): Promise<{ ok: boolean; cars: number; ms: number; error?: string }>;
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
    // Garage's public API does not expose its global unit setting, so callers must supply it.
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
    const status = error instanceof GarageError && error.status === 404 ? 404 : 502;
    send(res, status, { error: error instanceof Error ? error.message : 'Garage request failed.' });
  }
  return true;
}
