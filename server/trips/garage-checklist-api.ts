import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { GarageAdminService } from '../garage-api.ts';
import type { TripGarageVehicleStore } from './garage-vehicle-store.ts';
import type { TripStore } from './store.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}
function plusDays(date: string, days: number): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const value = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(value.getTime())) return undefined;
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Builds a read-only pre-trip checklist from the linked Garage car's live tasks and reminders. */
export async function handleTripGarageChecklistApi(
  req: IncomingMessage, res: ServerResponse, links?: TripGarageVehicleStore, trips?: TripStore, garage?: GarageAdminService,
): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/garage-checklist$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (req.method !== 'GET') { send(res, 405, { error: tl('Method not allowed.') }); return true; }
  if (!links || !trips) { send(res, 503, { error: tl('Trip Garage checklist is unavailable.') }); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); }
  catch { send(res, 400, { error: tl('Invalid Garage vehicle selection.') }); return true; }
  const trip = trips.get(tripId);
  if (!trip) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  const link = links.get(tripId);
  if (!link) { send(res, 404, { error: tl('Garage vehicle is not linked to this trip.') }); return true; }
  if (!garage) { send(res, 503, { error: tl('Garage connection is unavailable.') }); return true; }
  try {
    const result = await garage.car(link.carId);
    const car = result.car && typeof result.car === 'object' ? result.car as Record<string, unknown> : result;
    const tasks = Array.isArray(result.tasks) ? result.tasks as Array<Record<string, unknown>> : [];
    const reminders = Array.isArray(result.reminders) ? result.reminders as Array<Record<string, unknown>> : [];
    const openTasks = tasks.filter(task => task.column !== 'done').map(task => ({
      id: task.id, title: task.title, column: task.column, priority: task.priority,
      ...(typeof task.due === 'string' && task.due ? { dueDate: task.due } : {}),
      ...(typeof task.drive === 'string' && task.drive !== 'N/A' ? { drivingRestriction: task.drive } : {}),
    }));
    const drivingWarnings = openTasks.filter(task => task.drivingRestriction);
    const currentOdometer = finiteNumber(car.odometer);
    const routeDistanceMetres = trips.listDays(tripId).flatMap(day => trips.listRouteLegs(day.id))
      .reduce((sum, leg) => sum + leg.distanceMetres, 0);
    const tripDistance = routeDistanceMetres > 0
      ? routeDistanceMetres / (link.distanceUnit === 'km' ? 1000 : 1609.344) : undefined;
    const projectedOdometer = currentOdometer !== undefined && tripDistance !== undefined ? currentOdometer + tripDistance : undefined;
    const soonDate = plusDays(trip.endDate, 14);
    const dueReminders = reminders.filter(reminder => reminder.done !== true && reminder.manual !== true).flatMap(reminder => {
      const reasons: string[] = [];
      const dueDate = typeof reminder.dueDate === 'string' ? reminder.dueDate : '';
      if (dueDate && trip.startDate && dueDate < trip.startDate) reasons.push('overdue_date');
      else if (dueDate && trip.endDate && dueDate <= trip.endDate) reasons.push('due_during_trip');
      else if (dueDate && soonDate && dueDate <= soonDate) reasons.push('due_soon');
      const dueOdometer = finiteNumber(reminder.dueOdo);
      if (dueOdometer !== undefined && currentOdometer !== undefined && dueOdometer <= currentOdometer) reasons.push('overdue_odometer');
      else if (dueOdometer !== undefined && projectedOdometer !== undefined && dueOdometer <= projectedOdometer) reasons.push('due_by_odometer');
      return reasons.length ? [{
        id: reminder.id, title: reminder.title, dueDate: dueDate || null,
        dueOdometer: dueOdometer ?? null, reasons,
      }] : [];
    });
    send(res, 200, {
      tripId, garageCarId: link.carId, carLabel: link.carLabel, distanceUnit: link.distanceUnit,
      currentOdometer: currentOdometer ?? null, tripDistance: tripDistance ?? null,
      projectedOdometer: projectedOdometer ?? null,
      openTasks, drivingWarnings, dueReminders,
    });
  } catch {
    send(res, 503, { error: tl('Garage car data is unavailable.') });
  }
  return true;
}
