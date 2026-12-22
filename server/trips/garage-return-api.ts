import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { GarageAdminService } from '../garage-api.ts';
import type { TripCompletionStore } from './completion-store.ts';
import type { FillUp, TripCost, TripCostStore } from './costs.ts';
import type { TripGarageVehicle, TripGarageVehicleStore } from './garage-vehicle-store.ts';
import type { TripStore } from './store.ts';

const LITRES = { L: 1, us_gal: 3.785411784, imp_gal: 4.54609 };
interface ReturnFillUp { id: string; date: string; odometer: number; volume: number; cost: number; full: boolean; note?: string; sent: boolean }

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
const inUnit = (reading: number, from: 'km' | 'mi', to: 'km' | 'mi') => Math.round(from === to ? reading : from === 'mi' ? reading * 1.609344 : reading / 1.609344);
function volumeIn(fill: FillUp, link: TripGarageVehicle): number {
  const from = fill.units.split(':')[1] as keyof typeof LITRES, to = link.volumeUnit!;
  return from === to ? fill.volume : Math.round(fill.volume * LITRES[from] / LITRES[to] * 1000) / 1000;
}
/** Whether Garage already holds this fill-up: sent before with the answer lost, or typed in there by hand. */
function inGarage(history: unknown, fill: ReturnFillUp): boolean {
  return Array.isArray(history) && history.some(record => record && typeof record === 'object' && record.type === 'Fuel' && record.date === fill.date
    && Math.round(Number(record.odo)) === fill.odometer && Math.abs(Number(record.gallons) - fill.volume) < 0.005);
}
const message = (error: unknown) => error instanceof Error ? error.message : tl('Garage request failed.');

// Trips being sent right now, so a double click can't send a fill-up twice.
const sending = new Set<string>();

/**
 * GET /api/trips/:id/garage-return: a finished trip's fill-ups and end odometer reading, in Garage's units, for the person to check.
 * Before that, POST takes only an odometer reading: the one entered when the trip starts.
 * POST with { carId, fillUpIds, odometer? } sends the ones they chose to the trip's Garage car. Sent fill-ups are never sent again.
 */
export async function handleTripGarageReturnApi(
  req: IncomingMessage, res: ServerResponse, links?: TripGarageVehicleStore, trips?: TripStore, costs?: TripCostStore,
  completions?: TripCompletionStore, garage?: GarageAdminService, onSent?: (sent: { fillUps: number; odometer?: number; carLabel: string; tripId: string }) => void,
): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/garage-return$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (req.method !== 'GET' && req.method !== 'POST') { send(res, 405, { error: tl('Method not allowed.') }); return true; }
  if (!links || !trips || !costs || !completions || !garage) { send(res, 503, { error: tl('Garage connection is unavailable.') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { send(res, 400, { error: tl('Invalid Garage vehicle selection.') }); return true; }
  const trip = trips.get(tripId);
  if (!trip) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  const link = links.get(tripId);
  if (!link) { send(res, 404, { error: tl('Garage vehicle is not linked to this trip.') }); return true; }
  if (!link.volumeUnit) { send(res, 409, { error: tl('Garage volume unit must be selected for mile-based vehicles.') }); return true; }
  const finished = trip.status === 'completed';
  if (!finished && req.method === 'GET') { send(res, 409, { error: tl('Mark the trip done before sending it to Garage.') }); return true; }

  const fillUps = costs.list(tripId).filter((cost): cost is TripCost & { fillUp: FillUp } => !!cost.fillUp).map((cost): ReturnFillUp => ({
    id: cost.id, date: cost.fillUp.date, odometer: inUnit(cost.fillUp.odometer, cost.fillUp.units.startsWith('mi') ? 'mi' : 'km', link.distanceUnit),
    volume: volumeIn(cost.fillUp, link), cost: cost.amount, full: cost.fillUp.full, ...(cost.note ? { note: cost.note } : {}), sent: cost.garageCarId === link.carId,
  })).sort((a, b) => a.odometer - b.odometer || a.date.localeCompare(b.date));

  if (req.method === 'GET') {
    const outcome = completions.get(tripId).outcome;
    let current: number | null;
    try {
      const result = await garage.car(link.carId), car = (result.car && typeof result.car === 'object' ? result.car : result) as Record<string, unknown>;
      current = Number(car.odometer) || null;
      for (const fill of fillUps) if (!fill.sent && inGarage(result.history, fill)) { costs.markSent(tripId, fill.id, link.carId); fill.sent = true; }
    } catch (error) { send(res, 502, { error: message(error) }); return true; }
    send(res, 200, { carId: link.carId, carLabel: link.carLabel, distanceUnit: link.distanceUnit, volumeUnit: link.volumeUnit, currentOdometer: current,
      endOdometer: outcome?.endOdometer !== undefined ? inUnit(outcome.endOdometer, outcome.odometerUnit ?? 'km', link.distanceUnit) : null, fillUps });
    return true;
  }

  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 32768) { send(res, 413, { error: tl('Request is too large.') }); return true; } }
  let body: unknown;
  try { body = JSON.parse(text); } catch { send(res, 400, { error: tl('Request must contain valid JSON.') }); return true; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { error: tl('Request body must be a plain JSON object.') }); return true; }
  const { carId, fillUpIds, odometer } = body as Record<string, unknown>;
  if (!Array.isArray(fillUpIds) || fillUpIds.length > 1000 || fillUpIds.some(id => !fillUps.some(fill => fill.id === id))) { send(res, 400, { error: tl('Choose fill-ups of this trip.') }); return true; }
  if (odometer !== undefined && !(typeof odometer === 'number' && Number.isInteger(odometer) && odometer > 0 && odometer < 1e8)) { send(res, 400, { error: tl('Enter the odometer as a whole number.') }); return true; }
  // What was shown was for one car; if someone has changed it since, nothing goes to the new one unseen.
  if (carId !== link.carId) { send(res, 409, { error: tl('The trip\'s car has changed. Open this again to check what will be sent.') }); return true; }
  // Under way, only a reading goes. Garage refuses a fill-up below its odometer, so an earlier one waiting here would be lost.
  if (!finished && (fillUpIds.length || odometer === undefined)) { send(res, 409, { error: tl('Mark the trip done before sending it to Garage.') }); return true; }
  if (!finished && fillUps.some(fill => !fill.sent && fill.odometer < (odometer as number))) { send(res, 409, { error: tl('A fill-up on this trip has a lower reading. Send both when the trip is done.') }); return true; }
  if (sending.has(tripId)) { send(res, 409, { error: tl('This trip is being sent to Garage already.') }); return true; }
  sending.add(tripId);
  const done: string[] = [];
  let odometerSent = false, error: string | undefined;
  try {
    // In odometer order, stopping at the first problem: Garage refuses a reading lower than one it already has.
    const { history } = await garage.car(link.carId);
    for (const fill of fillUps.filter(item => fillUpIds.includes(item.id) && !item.sent)) {
      if (!inGarage(history, fill)) {
        await garage.addFuel(link.carId, { odometer: fill.odometer, date: fill.date, volume: fill.volume, cost: fill.cost, fill: fill.full ? 'full' : 'partial', ...(fill.note ? { notes: fill.note } : {}) });
        done.push(fill.id);
      }
      costs.markSent(tripId, fill.id, link.carId);
    }
    if (odometer !== undefined) odometerSent = (await garage.addOdometer(link.carId, odometer as number)).updated === true;
  } catch (cause) { error = message(cause); }
  finally { sending.delete(tripId); }
  if (done.length || odometerSent) onSent?.({ fillUps: done.length, ...(odometerSent ? { odometer: odometer as number } : {}), carLabel: link.carLabel, tripId });
  send(res, error ? 502 : 200, { sentFillUps: done.length, odometerSent, ...(error ? { error } : {}) });
  return true;
}
