import tzLookup from '@photostructure/tz-lookup';
import type { Trip } from './model.ts';

const names = new Map<string, string | undefined>();
/** The zone's current name, or undefined when this Node doesn't know it. Remembered, as asking is slow and the trip list asks for every trip. */
function known(zone?: string): string | undefined {
  if (!zone) return undefined;
  if (!names.has(zone)) { let name; try { name = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { /* not a zone */ } names.set(zone, name); }
  return names.get(zone);
}

/** The zone of the trip's starting place, else the container's TZ. Looked up in a table shipped with the app, so no place leaves the server. */
export function automaticTimeZone(trip: Pick<Trip, 'startLocation'>): string {
  let zone: string | undefined;
  try { zone = tzLookup(trip.startLocation.latitude, trip.startLocation.longitude); } catch { /* not a place on Earth */ }
  // Etc/ zones are open sea.
  return (zone && !zone.startsWith('Etc/') ? known(zone) : undefined) ?? (process.env.TZ ? known(process.env.TZ) : Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
}

/** The time zone the trip is in: the one chosen in Trip settings, else the automatic one. */
export const tripTimeZone = (trip: Pick<Trip, 'startLocation' | 'preferences'>): string => trip.preferences.timeZone ?? automaticTimeZone(trip);
