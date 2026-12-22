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
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
function text(value: unknown): string { return typeof value === 'string' ? value.slice(0, 200) : ''; }
/** Garage's address for links people open, or nothing when it isn't a web address. */
function linkBase(address: unknown): string | undefined {
  try {
    const url = new URL(String(address));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname.replace(/\/+$/, '') : undefined;
  } catch { return undefined; }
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
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = /^\/api\/trips\/([^/]+)\/garage-checklist$/.exec(url.pathname);
  if (!match) return false;
  if (req.method !== 'GET') { send(res, 405, { error: tl('Method not allowed.') }); return true; }
  const margin = url.searchParams.get('marginKm');
  if (margin !== null && !(/^\d{1,5}(\.\d+)?$/.test(margin) && Number(margin) <= 10000)) { send(res, 400, { error: tl('The margin must be from 0 to 10,000 km.') }); return true; }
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
    const tasks = Array.isArray(result.tasks) ? result.tasks.filter(isRecord) : [];
    const reminders = Array.isArray(result.reminders) ? result.reminders.filter(isRecord) : [];
    const base = linkBase(garage.status().address);
    const taskLink = (task: Record<string, unknown>) => base && task.id ? { url: `${base}/task/${encodeURIComponent(String(task.id))}` } : {};
    // A trip with only one date is a day trip; one with no dates could leave today.
    const today = new Date().toISOString().slice(0, 10), dated = Boolean(trip.startDate || trip.endDate);
    const departure = trip.startDate || today, tripEnd = trip.endDate || trip.startDate || today;
    const soonDate = plusDays(tripEnd, 14);
    const dateReason = (date: string): string | undefined => !date ? undefined : date < departure ? 'overdue_date'
      : dated && date <= tripEnd ? 'due_during_trip' : soonDate && date <= soonDate ? (dated ? 'due_soon' : 'due_by_date') : undefined;
    const limitRank = (drive: unknown) => drive === 'Moving in garage' ? 0 : typeof drive === 'string' && drive && drive !== 'N/A' ? 1 : 2;
    const jobs = tasks.filter(task => task.column !== 'done').sort((a, b) => limitRank(a.drive) - limitRank(b.drive)).map(task => ({
      id: task.id, title: text(task.title), scheduleId: task.scheduleId, ...taskLink(task), column: task.column, priority: task.priority,
      ...(isDate(task.due) ? { dueDate: task.due } : {}),
      ...(limitRank(task.drive) < 2 ? { drivingRestriction: text(task.drive) } : {}),
    }));
    // Jobs finished since the car was chosen for this trip show as ticked; older ones are Garage's history, not this trip's.
    const closedTasks = tasks.filter(task => task.column === 'done' && typeof task.doneAt === 'string' && task.doneAt.slice(0, 10) >= link.linkedAt.slice(0, 10))
      .map(task => ({ id: task.id, title: text(task.title), ...taskLink(task) }));
    const currentOdometer = finiteNumber(result.odometer) ?? finiteNumber(car.odometer);
    const routeDistanceMetres = trips.listDays(tripId).flatMap(day => trips.listRouteLegs(day.id))
      .reduce((sum, leg) => sum + leg.distanceMetres, 0);
    const tripDistance = routeDistanceMetres > 0
      ? routeDistanceMetres / (link.distanceUnit === 'km' ? 1000 : 1609.344) : undefined;
    const projectedOdometer = currentOdometer !== undefined && tripDistance !== undefined ? currentOdometer + tripDistance : undefined;
    const marginDistance = Number(margin ?? 0) / (link.distanceUnit === 'km' ? 1 : 1.609344);
    const due = reminders.filter(reminder => reminder.done !== true && reminder.manual !== true).flatMap(reminder => {
      const reasons: string[] = [];
      // What Garage works out itself, such as a repeating reminder's next distance from its history. Older versions don't send it.
      const worked = isRecord(reminder.due) ? reminder.due : {};
      const dueDate = [reminder.dueDate, worked.date].find(isDate) ?? '';
      const byDate = dateReason(dueDate);
      if (byDate) reasons.push(byDate);
      const dueOdometer = finiteNumber(reminder.dueOdo) ?? finiteNumber(worked.odometer);
      if (dueOdometer !== undefined && currentOdometer !== undefined && dueOdometer <= currentOdometer) reasons.push('overdue_odometer');
      else if (dueOdometer !== undefined && projectedOdometer !== undefined && dueOdometer <= projectedOdometer) reasons.push('due_by_odometer');
      else if (dueOdometer !== undefined && projectedOdometer !== undefined && dueOdometer <= projectedOdometer + marginDistance) reasons.push('due_within_margin');
      // Garage's own "due soon", which people set there, also covers a trip with no route yet.
      if (!reasons.length && (worked.status === 'soon' || worked.status === 'overdue')) reasons.push('soon_in_garage');
      return reasons.length ? [{
        id: reminder.id, title: text(reminder.title), ...(base ? { url: `${base}/car/${encodeURIComponent(link.carId)}/reminders` } : {}), dueDate: dueDate || null,
        dueOdometer: dueOdometer ?? null, reasons,
      }] : [];
    });
    // A reminder that has raised an open job (Garage does this as one gets close) is listed once, as that job.
    // A job's own target date counts the same way.
    const openTasks = jobs.map(({ scheduleId, ...job }) => {
      const reason = dateReason(job.dueDate ?? '');
      const reminder = (scheduleId ? due.find(item => item.id === scheduleId) : undefined)
        ?? (reason ? { dueDate: job.dueDate, dueOdometer: null, reasons: [reason] } : undefined);
      return reminder ? { ...job, reminder: { dueDate: reminder.dueDate, dueOdometer: reminder.dueOdometer, reasons: reminder.reasons } } : job;
    });
    const drivingWarnings = openTasks.filter(task => task.drivingRestriction);
    const dueReminders = due.filter(item => !jobs.some(job => job.scheduleId === item.id));
    send(res, 200, {
      tripId, garageCarId: link.carId, carLabel: link.carLabel, distanceUnit: link.distanceUnit,
      currentOdometer: currentOdometer ?? null, tripDistance: tripDistance ?? null,
      projectedOdometer: projectedOdometer ?? null,
      openTasks, closedTasks, drivingWarnings, dueReminders,
    });
  } catch {
    send(res, 503, { error: tl('Garage car data is unavailable.') });
  }
  return true;
}
