import type { GpxTrackPoint } from './gpx.ts';

const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/;

/** The UTC offset of a time zone at an instant, in milliseconds. */
function offsetAt(timeZone: string, time: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(time).map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(time / 1000) * 1000;
}

/** When a photo was taken: its own offset if the camera wrote one, otherwise its clock read in the trip's time zone. */
export function photoInstant(takenAt: string | undefined, timeZone?: string): number | undefined {
  if (!takenAt) return undefined;
  if (ZONED.test(takenAt)) { const time = Date.parse(takenAt); return Number.isFinite(time) ? time : undefined; }
  const wall = Date.parse(takenAt + 'Z');
  if (!timeZone || !Number.isFinite(wall)) return undefined;
  const guess = wall - offsetAt(timeZone, wall);
  return wall - offsetAt(timeZone, guess);
}

/**
 * Where the track was at a time: between the two points around it, when they are close enough in time or place
 * to trust (a phone may stop logging while parked). Times outside the track are not guessed.
 */
export function trackPositionAt(segments: readonly GpxTrackPoint[][], time: number, maxGapMs = 15 * 60_000, maxStillMetres = 250): { latitude: number; longitude: number } | undefined {
  const points = segments.flat().filter(point => point.time).map(point => ({ ...point, at: Date.parse(point.time!) })).sort((a, b) => a.at - b.at);
  const after = points.findIndex(point => point.at >= time);
  if (after < 0) return undefined;
  const b = points[after];
  if (b.at === time) return { latitude: b.latitude, longitude: b.longitude };
  const a = points[after - 1];
  if (!a) return undefined;
  const still = Math.hypot(b.latitude - a.latitude, (b.longitude - a.longitude) * Math.cos(a.latitude * Math.PI / 180)) * 111_195 <= maxStillMetres;
  if (b.at - a.at > maxGapMs && !still) return undefined;
  const share = (time - a.at) / (b.at - a.at);
  return { latitude: a.latitude + (b.latitude - a.latitude) * share, longitude: a.longitude + (b.longitude - a.longitude) * share };
}
