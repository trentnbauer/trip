export interface PhotoPlacementCandidate {
  tripDayId: string;
  stopId: string;
  latitude: number;
  longitude: number;
  visitedAt?: string;
}
export interface PhotoPlacementInput {
  latitude?: number;
  longitude?: number;
  /** An absolute timestamp with a timezone; EXIF local wall-clock values must be resolved before passing them here. */
  takenAt?: string;
}
export type PhotoPlacement =
  | { kind: 'stop'; tripDayId: string; stopId: string; method: 'gps' | 'time'; distanceMetres?: number }
  | { kind: 'between_stops'; tripDayId: string; fromStopId: string; toStopId: string; method: 'time' }
  | { kind: 'unassigned'; reason: 'invalid_location' | 'gps_not_near_stop' | 'no_time_match' | 'no_candidates' };

const validCoordinate = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
const validInstant = (value: string) => /\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const radians = (degrees: number) => degrees * Math.PI / 180;
function distanceMetres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = radians(bLat - aLat), dLon = radians(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Places GPS photos at a nearby visited stop; timestamp-only photos can be attached to the leg between visits. */
export function matchPhotoPlacement(
  photo: PhotoPlacementInput,
  candidates: readonly PhotoPlacementCandidate[],
  options: { maxStopDistanceMetres?: number; maxTimeDistanceMs?: number } = {},
): PhotoPlacement {
  if (!candidates.length) return { kind: 'unassigned', reason: 'no_candidates' };
  const maxDistance = options.maxStopDistanceMetres ?? 250;
  if (!Number.isFinite(maxDistance) || maxDistance < 0) throw new RangeError('Maximum stop distance must be non-negative.');
  const hasLat = photo.latitude !== undefined, hasLon = photo.longitude !== undefined;
  if (hasLat !== hasLon || (hasLat && !validCoordinate(photo.latitude!, photo.longitude!))) {
    return { kind: 'unassigned', reason: 'invalid_location' };
  }
  if (hasLat && hasLon) {
    const nearest = candidates.filter(c => validCoordinate(c.latitude, c.longitude))
      .map(c => ({ candidate: c, distance: distanceMetres(photo.latitude!, photo.longitude!, c.latitude, c.longitude) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest && nearest.distance <= maxDistance) {
      return { kind: 'stop', tripDayId: nearest.candidate.tripDayId, stopId: nearest.candidate.stopId, method: 'gps', distanceMetres: Math.round(nearest.distance) };
    }
    return { kind: 'unassigned', reason: 'gps_not_near_stop' };
  }
  if (!photo.takenAt || !validInstant(photo.takenAt)) return { kind: 'unassigned', reason: 'no_time_match' };
  const photoTime = Date.parse(photo.takenAt);
  const visited = candidates.filter(c => c.visitedAt && validInstant(c.visitedAt))
    .map(c => ({ candidate: c, time: Date.parse(c.visitedAt!) }))
    .sort((a, b) => a.time - b.time);
  const before = [...visited].reverse().find(v => v.time <= photoTime);
  const after = visited.find(v => v.time >= photoTime);
  if (before && after && before.candidate.stopId !== after.candidate.stopId
    && before.candidate.tripDayId === after.candidate.tripDayId) {
    return { kind: 'between_stops', tripDayId: before.candidate.tripDayId,
      fromStopId: before.candidate.stopId, toStopId: after.candidate.stopId, method: 'time' };
  }
  const nearest = visited.map(v => ({ ...v, distance: Math.abs(v.time - photoTime) }))
    .sort((a, b) => a.distance - b.distance)[0];
  const maxTime = options.maxTimeDistanceMs ?? 2 * 60 * 60 * 1000;
  if (nearest && Number.isFinite(maxTime) && maxTime >= 0 && nearest.distance <= maxTime) {
    return { kind: 'stop', tripDayId: nearest.candidate.tripDayId, stopId: nearest.candidate.stopId, method: 'time' };
  }
  return { kind: 'unassigned', reason: 'no_time_match' };
}
