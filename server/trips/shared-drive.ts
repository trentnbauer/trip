import { createHash } from 'node:crypto';
import type { ProviderApiOptions } from '../providers/api.ts';
import type { TripCompletionStore } from './completion-store.ts';
import type { TripCostStore } from './costs.ts';
import { gpxSegments } from './gpx.ts';
import type { JournalStore } from './journal-store.ts';
import type { Location, Trip } from './model.ts';
import { publicPhoto } from './photo-thumbnail.ts';
import type { TripPhotoMetadata, TripPhotoStore } from './photo-store.ts';
import { dayPoints, driveBetween, STRAIGHT_LINE } from './route-refresh.ts';
import { metresApart, nearHome, place, routeOptions, soon, townOf } from './share-link.ts';
import type { TripStore } from './store.ts';
import type { TripTrackMetadata, TripTrackStore } from './track-store.ts';
import { tripTimeZone } from './trip-zone.ts';

/** What a link to a finished drive can show besides its days, stops and roads. */
export const DRIVE_EXTRAS = ['photos', 'notes', 'costs'] as const;
export type DriveExtra = typeof DRIVE_EXTRAS[number];
/** The stores a finished drive is kept in. */
export interface DriveStores { journalStore?: JournalStore; costStore?: TripCostStore; completionStore?: TripCompletionStore; photoStore?: TripPhotoStore; trackStore?: TripTrackStore }

/** A distance to the nearest 10 km: an exact one, less the roads on the map, says how far home is from the first stop. */
const about = (metres: number) => Math.max(1, Math.round(metres / 10_000)) * 10_000;
/** A recorded road is only shown when it keeps this far from home, and it starts and ends this close to the two stops it is between. */
const HOME_METRES = 5000, STOP_METRES = 2000, MAX_ROAD_POINTS = 500;

/** Google's encoded polyline, as web/polyline.js reads it. */
function polyline(points: Array<Pick<Location, 'latitude' | 'longitude'>>): string {
  let out = '', last = [0, 0];
  for (const { latitude, longitude } of points) {
    const now = [Math.round(latitude * 1e5), Math.round(longitude * 1e5)];
    for (const i of [0, 1]) {
      let n = now[i] - last[i];
      n = n < 0 ? ~(n << 1) : n << 1;
      for (; n >= 0x20; n >>= 5) out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      out += String.fromCharCode(n + 63);
    }
    last = now;
  }
  return out;
}

type Road = Array<Location & { at: number }>;
/** Every recorded point of a track that has a time, in order. */
const roadOf = (tripId: string, trackId: string, tracks: TripTrackStore): Road => gpxSegments(tracks.get(tripId, trackId)!.data).flat()
  .flatMap(p => p.time ? [{ label: '', latitude: p.latitude, longitude: p.longitude, at: Date.parse(p.time) }] : []).sort((a, b) => a.at - b.at);
// Where each track begins and stops. A track never changes, and every photo on the page asks, so it isn't read from the file each time.
const ends = new Map<string, Road>();
function trackEnds(tripId: string, trackId: string, tracks: TripTrackStore): Road {
  let found = ends.get(trackId);
  if (!found) {
    const road = roadOf(tripId, trackId, tracks);
    found = road.length ? [road[0], road.at(-1)!] : [];
    if (ends.size >= 1000) ends.delete(ends.keys().next().value!);
    ends.set(trackId, found);
  }
  return found;
}

/** The places of a finished drive that are nobody's business: where the trip starts and ends, and where recording really began and stopped, unless that was at a stop. */
function privatePlaces(store: TripStore, trip: Trip, tracks?: TripTrackStore): Location[] {
  const stops = store.listDays(trip.id).flatMap(day => store.listDayStops(day.id).map(({ stop }) => stop.location)).filter(l => !nearHome(trip, l));
  const points = (tracks?.list(trip.id) ?? []).flatMap(({ id }) => trackEnds(trip.id, id, tracks!)).sort((a, b) => a.at - b.at);
  return [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : []), ...[...points.slice(0, 1), ...points.slice(-1)].filter(p => !stops.some(l => metresApart(p, l) <= 300))];
}
const photoName = (token: string, photoId: string) => createHash('sha256').update([token, 'photo', photoId].join(' ')).digest('base64url').slice(0, 22);
/** The photos a link shows, under names that work on this link only. One without a place, or placed at a stop only by its time, may have been taken at home, so it is left out until someone places it. */
function shownPhotos(token: string, trip: Trip, homes: Location[], store: TripStore, photos?: TripPhotoStore): Array<{ name: string; photo: TripPhotoMetadata }> {
  const stops = store.listDays(trip.id).flatMap(day => store.listDayStops(day.id).map(({ stop }) => stop));
  const guessed = (p: TripPhotoMetadata) => p.placementMethod === 'track' && stops.some(s => s.id === p.stopId && s.location.latitude === p.latitude && s.location.longitude === p.longitude);
  return (photos?.list(trip.id) ?? [])
    .filter(p => p.latitude !== undefined && p.longitude !== undefined && !guessed(p) && !homes.some(h => metresApart(h, { label: '', latitude: p.latitude!, longitude: p.longitude! }) <= 300))
    .sort((a, b) => (a.takenAt ?? '~').localeCompare(b.takenAt ?? '~')).map(photo => ({ name: photoName(token, photo.id), photo }));
}

/** A shown photo without the location, time and camera that may be written inside its file, or undefined. */
export async function sharedPhoto(token: string, name: string, thumbnail: boolean, store: TripStore, trip: Trip, kept: DriveStores): Promise<Uint8Array | undefined> {
  const found = shownPhotos(token, trip, privatePlaces(store, trip, kept.trackStore), store, kept.photoStore).find(p => p.name === name)?.photo;
  // Trip makes the small copies itself, without any of it.
  const small = found && thumbnail ? kept.photoStore!.getThumbnail(trip.id, found.id) : undefined;
  const whole = found && !small ? kept.photoStore!.get(trip.id, found.id) : undefined;
  return small ?? (whole && publicPhoto(whole.data));
}

/** The longest of the tracks recorded on each date, where two cover the same time, added up. */
function drivenOn(tracks: TripTrackMetadata[], localDay: (iso: string) => string): Map<string, number> {
  const kept: TripTrackMetadata[] = [], days = new Map<string, number>(), at = (iso?: string) => Date.parse(iso!);
  for (const t of tracks.filter(t => t.startedAt && t.endedAt).sort((a, b) => b.distanceMetres - a.distanceMetres)) {
    if (kept.some(k => at(t.startedAt) < at(k.endedAt) && at(k.startedAt) < at(t.endedAt))) continue;
    kept.push(t);
    const day = localDay(t.startedAt!);
    days.set(day, (days.get(day) ?? 0) + t.distanceMetres);
  }
  return days;
}

/**
 * The page of a finished drive on a read-only link, as answers for web/app.js. Copied field by field, so nothing added to a trip later is public by accident.
 * Where it starts and ends is always the middle of the town. Left out: when it left and got back, exact distances, the recorded road between home and
 * the nearest stops, stops that were skipped or are near home, exact photo positions, odometer readings.
 */
export async function sharedDrive(token: string, trip: Trip, show: readonly DriveExtra[], store: TripStore, providers: ProviderApiOptions, kept: DriveStores) {
  const outcome = kept.completionStore!.get(trip.id).outcome!, zone = tripTimeZone(trip), options = routeOptions(store, trip);
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  // The clock where the trip was, to the minute and without a zone, so it reads the same wherever the page is opened.
  const clock = (iso: string) => parts.format(new Date(iso)).replace(' ', 'T'), localDay = (iso: string) => clock(iso).slice(0, 10);
  const tracks = kept.trackStore?.list(trip.id) ?? [], roads = tracks.map(({ id }) => roadOf(trip.id, id, kept.trackStore!)), homes = privatePlaces(store, trip, kept.trackStore), driven = drivenOn(tracks, localDay);
  const homeTowns = [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : [])];
  const towns = await Promise.all(homeTowns.map(home => townOf(home, providers.geocoding)));
  const town = (l: Location) => towns[homeTowns.length > 1 && metresApart(homeTowns[1], l) < metresApart(homeTowns[0], l) ? 1 : 0];

  const plan = store.listDays(trip.id).sort((a, b) => a.dayNumber - b.dayNumber)
    .map(day => ({ day, stops: store.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order) }));
  // A trip finished without marking any stop still shows its stops, without times.
  const any = plan.some(({ stops }) => stops.some(s => s.association.visitedAt));
  const visits = new Map<string, number>(), ids = new Map<string, string>();
  for (const { day, stops } of plan) for (const { stop, association } of stops) {
    if (nearHome(trip, stop.location) || (any && !association.visitedAt)) continue;
    ids.set(day.id + stop.id, 's' + (ids.size + 1));
    // A stop ticked when the trip was finished has the time of the one beside it plus a moment (tickedAt in web/app.js), so its own isn't known.
    const at = Date.parse(association.visitedAt ?? '');
    if (at && !stops.some(o => { const after = at - Date.parse(o.association.visitedAt ?? ''); return after > 0 && after < 1000; })) visits.set(day.id + stop.id, at);
  }

  /** The recorded road between two visits, when it was recorded all the way and never came near home. */
  const roadBetween = (from: Location, left: number, to: Location, reached: number) => {
    for (const road of roads) {
      // From the last point before one visit to the first after the other: a parked phone may stop recording.
      const first = road.findLastIndex(p => p.at <= left), last = road.findIndex(p => p.at >= reached), points = first < 0 || last < 0 ? [] : road.slice(first, last + 1);
      if (points.length < 2 || metresApart(points[0], from) > STOP_METRES || metresApart(points.at(-1)!, to) > STOP_METRES) continue;
      if (points.some(p => homes.some(h => metresApart(p, h) < HOME_METRES))) return undefined;
      const every = Math.ceil(points.length / MAX_ROAD_POINTS);
      return polyline([from, ...points.filter((_, i) => i % every === 0), to]);
    }
  };

  const actual = outcome.actualStartedAt ? { start: localDay(outcome.actualStartedAt), end: localDay(outcome.actualEndedAt ?? outcome.completedAt) } : undefined;
  const base = '/api/trips/shared', answers: Record<string, unknown> = {}, days: Array<{ id: string; dayNumber: number; date?: string; about?: number }> = [];
  let routing = providers.routing, before: { at: Location; key?: string } | undefined;
  for (const [n, { day, stops }] of plan.entries()) {
    const id = 'd' + (n + 1), saved = store.listRouteLegs(day.id), shown = stops.filter(s => ids.has(day.id + s.stop.id));
    // As drivenDate in web/app.js.
    const seen = actual && shown.flatMap(s => s.association.visitedAt ? [localDay(s.association.visitedAt)] : []).filter(d => d >= actual.start && d <= actual.end).sort()[0];
    const counted = actual && new Date(Date.parse(actual.start + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const date = actual ? seen ?? (counted! <= actual.end ? counted : undefined) : day.date;
    // The day's places: its stops that are shown, and the middle of the town for home.
    const points = dayPoints(store, trip.id, day.id)
      .filter(p => !p.stopId || ids.has(day.id + p.stopId) || nearHome(trip, p.location))
      .map((p, i) => {
        if (!i && before && !day.startLocation) return before;
        if (nearHome(trip, p.location)) return { at: town(p.location), key: undefined };
        return { at: p.location as Location, key: p.stopId && day.id + p.stopId };
      }).filter((p): p is { at: Location; key: string | undefined } => !!p.at);
    let metres = 0;
    const legs = [];
    for (const [i, to] of points.entries()) {
      const from = points[i - 1];
      if (!from || metresApart(from.at, to.at) < 1) continue;
      const left = from.key && visits.get(from.key), reached = to.key && visits.get(to.key);
      let drive: { distanceMetres: number; geometry?: string; provider: string } | undefined = saved.find(l => metresApart(l.fromLocation, from.at) < 1 && metresApart(l.toLocation, to.at) < 1);
      if (!drive) {
        const asked = driveBetween(from.at, to.at, options, routing);
        drive = await soon(asked) ?? await driveBetween(from.at, to.at, options);
        if (drive.provider === STRAIGHT_LINE) routing = undefined; // not answering: don't keep the page waiting for every drive
      }
      metres += drive.distanceMetres;
      const road = left && reached ? roadBetween(from.at, left, to.at, reached) : undefined;
      legs.push({ id: `${id}-${i}`, fromLocation: place(from.at), toLocation: place(to.at), provider: road ? 'recorded' : drive.provider, geometry: road ?? drive.geometry });
    }
    before = points.at(-1) ?? before;
    const far = date && driven.get(date) || metres;
    answers[`${base}/days/${id}/route-legs`] = { routeLegs: legs };
    answers[`${base}/days/${id}/stops`] = { stops: shown.map(({ stop }, order) => {
      const at = visits.get(day.id + stop.id);
      return { association: { order, ...(at ? { visitedAt: clock(new Date(at).toISOString()) } : {}) }, stop: { id: ids.get(day.id + stop.id), name: stop.name, category: stop.category, location: place(stop.location) } };
    }) };
    days.push({ id, dayNumber: day.dayNumber, ...(date ? { date } : {}), ...(far ? { about: about(far) } : {}) });
  }
  answers[base + '/days'] = { days };
  answers[base + '/lifecycle'] = { phase: 'completed', outcome: outcome.distanceMetres ? { distanceMetres: about(outcome.distanceMetres), distanceSource: outcome.distanceSource } : {} };
  const start = town(trip.startLocation), end = town(trip.endLocation ?? trip.startLocation); // no end: back where it started, as in dayPoints
  answers['/api/trips'] = {
    trips: [{
      id: 'shared', name: trip.name, status: 'completed', startDate: actual?.start ?? trip.startDate, endDate: actual?.end ?? trip.endDate, preferences: { lunchWindow: {}, dinnerWindow: {} },
      startLocation: start, endLocation: end,
    }],
    access: { shared: 'view' },
  };

  const dayOf = (dayId?: string) => { const n = plan.findIndex(({ day }) => day.id === dayId); return n < 0 ? {} : { dayId: 'd' + (n + 1) }; };
  // Where a photo is on the map: at its stop, or to about a kilometre on the road, and nowhere when it was taken as near home as a road isn't shown.
  if (show.includes('photos')) answers[base + '/photos'] = shownPhotos(token, trip, homes, store, kept.photoStore).map(({ name, photo }) => {
    const n = photo.takenAt ? days.findIndex(d => d.date === photo.takenAt!.slice(0, 10)) : -1;
    const stopId = photo.stopId && ids.get((photo.dayId ?? '') + photo.stopId), stop = stopId && plan.flatMap(({ stops }) => stops).find(s => s.stop.id === photo.stopId)!.stop.location;
    const at = { label: '', latitude: photo.latitude!, longitude: photo.longitude! }, rough = (n: number) => Math.round(n * 100) / 100;
    return { id: name, thumbnailByteLength: 1, ...(stop ? { stopId, latitude: stop.latitude, longitude: stop.longitude } : homes.some(h => metresApart(h, at) < HOME_METRES) ? {} : { latitude: rough(at.latitude), longitude: rough(at.longitude) }), ...(photo.dayId ? dayOf(photo.dayId) : n < 0 ? {} : { dayId: 'd' + (n + 1) }) };
  });
  if (show.includes('notes')) answers[base + '/journal'] = (kept.journalStore?.list(trip.id) ?? []).map((n, i) => ({ id: 'n' + (i + 1), ...(n.title ? { title: n.title } : {}), body: n.body, occurredAt: clock(n.occurredAt), ...dayOf(n.dayId) }));
  if (show.includes('costs')) answers[base + '/costs'] = (kept.costStore?.list(trip.id) ?? []).map((c, i) => {
    const stopId = c.stopId && ids.get((c.dayId ?? '') + c.stopId);
    // What was written about a cost at a place that isn't shown could name it.
    return { id: 'c' + (i + 1), category: c.category, amount: c.amount, ...dayOf(c.dayId), ...(stopId ? { stopId } : {}), ...(c.note && (stopId || !c.stopId) ? { note: c.note } : {}) };
  });
  return answers;
}
