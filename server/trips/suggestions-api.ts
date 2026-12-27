import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tx } from '../../lib/i18n.ts';
import type { AiLogEntry } from '../providers/ai-log.ts';
import type { Location, Place, Stop, StopCategory, Trip, TripDay, TripDayStop } from './model.ts';
import type { ApplyItineraryDayInput, AppUser, TripStore } from './store.ts';
import { DIRECTIONS, isProviderResponse, type Direction, type Heading, type AiItineraryRequest, type AiPlaceIdea, type AiPlaceIdeasRequest, type AiItinerarySuggestion, type AiStopCandidate, type GeocodedLocation, type GeocodingProvider, type ItinerarySuggestionProvider, type PlacesProvider, type ProviderMetadata, type RoutingProvider, type TripBrief } from '../providers/contracts.ts';
import { logProviderFailure, searchPlaces } from '../providers/api.ts';
import { ProviderHttpError } from '../providers/openai-compatible.ts';
import { restoreKeptStops, validateAiItinerarySuggestion } from '../providers/ai-validation.ts';
import { decodePolyline } from '../exports/gpx.ts';
import { asMeal, fitDays } from './day-fit.ts';
import { estimateSegment, verifySuggestionRoutes, type SuggestionRouteVerification } from './route-verification.ts';
import { buildSuggestionSchedules, MEAL_MINUTES, type SuggestionSchedules } from './suggestion-schedule.ts';
import { straightLineMetres } from './route-refresh.ts';
import { goldenHourWarnings } from './golden-hour.ts';
import { assessSuggestionOpeningHours, type SuggestionOpeningHoursResult } from './opening-hours.ts';
import { visitedElsewhere, type EarlierVisit } from './visited.ts';

export interface ItinerarySuggestionProviders {
  geocoding?: GeocodingProvider;
  places?: PlacesProvider;
  itinerary?: ItinerarySuggestionProvider;
  routing?: RoutingProvider;
  aiLog?: (entry: AiLogEntry) => Promise<void>;
}
const validCategories = new Set<StopCategory>(['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest']);
class RequestError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

interface StoredSuggestionDraft {
  id: string;
  tripId: string;
  createdAt: number;
  revisionNumber: number;
  suggestion: AiItinerarySuggestion;
  candidates: Place[];
  existingStopIdsByPlaceId: Map<string, string>;
  routeVerification: SuggestionRouteVerification;
  daySchedules: SuggestionSchedules;
  openingHoursChecks: SuggestionOpeningHoursResult;
  unresolvedRequiredStops: string[];
  defaultVisitDurationMinutes: number;
  missingOvernightAccommodationDays: number[];
  /** Only this day is applied; see TripStore.applyItinerarySuggestion. */
  redoDay?: number;
  /** The traveller moved a saved stop past another one. */
  reordered: boolean;
  /** Saved stops whose length the draft would change, by place ID, with the length they have now. */
  changedFrom: Record<string, number>;
  /** The same draft with one new stop taken out, or one saved stop's length left as it is, and times worked out again. */
  without: (placeId: string) => Promise<Record<string, unknown>>;
  /** The same draft with its days put in another order. */
  arranged: (days: AiItinerarySuggestion['days'], reordered: boolean) => Promise<Record<string, unknown>>;
  /** The same draft with one more stop, found along the drive that ends at this place, or at the day's end. */
  withStop: (dayNumber: number, before: string | undefined, prompt: string) => Promise<Record<string, unknown>>;
}
const suggestionDrafts = new Map<string, StoredSuggestionDraft>();
const SUGGESTION_DRAFT_TTL_MS = 15 * 60 * 1000;
const MAX_SUGGESTION_DRAFTS = 50;
function storeSuggestionDraft(draft: Omit<StoredSuggestionDraft, 'id' | 'createdAt'>): string {
  const now = Date.now();
  for (const [id, item] of suggestionDrafts) if (now - item.createdAt > SUGGESTION_DRAFT_TTL_MS) suggestionDrafts.delete(id);
  while (suggestionDrafts.size >= MAX_SUGGESTION_DRAFTS) {
    const oldest = suggestionDrafts.keys().next().value as string | undefined;
    if (!oldest) break;
    suggestionDrafts.delete(oldest);
  }
  const id = randomUUID();
  suggestionDrafts.set(id, { ...draft, id, createdAt: now });
  return id;
}
function getSuggestionDraft(id: string): StoredSuggestionDraft | undefined {
  const draft = suggestionDrafts.get(id);
  if (!draft) return undefined;
  if (Date.now() - draft.createdAt > SUGGESTION_DRAFT_TTL_MS) {
    suggestionDrafts.delete(id);
    return undefined;
  }
  return draft;
}

/** Answers with one line of JSON per event as things are found, for a request that accepts text/event-stream. */
interface EventStream { send(event: object): void; end(event: object): void; readonly closed: boolean }
function openStream(res: ServerResponse): EventStream {
  // Of the streaming types, this one is passed on at once by Cloudflare and its tunnel; the header asks the same of nginx.
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  const write = (text: string) => { if (!res.destroyed && !res.writableEnded) res.write(text); };
  // Proxies give up on an answer that stays silent, and an AI can think for a minute.
  const beat = setInterval(() => write(':\n\n'), 15_000);
  res.on('close', () => clearInterval(beat));
  const send = (event: object) => write('data: ' + JSON.stringify(event) + '\n\n');
  return { send, end(event) { send(event); clearInterval(beat); res.end(); }, get closed() { return res.destroyed; } };
}
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function parseIntegerParameter(url: URL, name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw)) throw new RequestError('Invalid ' + name + ' query parameter.');
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new RequestError('Invalid ' + name + ' query parameter.');
  return value;
}
function parseStartTime(url: URL): string {
  const value = url.searchParams.get('startTime') ?? '09:00';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RequestError('Invalid startTime query parameter.');
  return value;
}
function excluded(place: Place, exclusions: string[]): boolean {
  const searchable = (place.name + ' ' + (place.description ?? '')).toLocaleLowerCase();
  return exclusions.some(item => searchable.includes(item.toLocaleLowerCase()));
}
function savedStopCandidate(stop: Stop): AiStopCandidate {
  const placeId = stop.placeId ?? 'saved-stop:' + stop.id;
  const place: Place = {
    id: placeId,
    name: stop.name,
    category: stop.category,
    location: stop.location,
    ...(stop.description ? { description: stop.description } : {}),
    source: { provider: 'saved-stop', ...(stop.placeId ? { providerPlaceId: stop.placeId } : {}) },
  };
  return { placeId, place };
}
function isValidPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const place = value as Partial<Place>;
  const location = place.location;
  return typeof place.id === 'string' && !!place.id.trim()
    && typeof place.name === 'string' && !!place.name.trim() && place.name.length <= 120
    && typeof place.category === 'string' && validCategories.has(place.category)
    && !!location && typeof location.label === 'string' && !!location.label.trim()
    && Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
    && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180
    && (place.description === undefined || typeof place.description === 'string' && place.description.length <= 2000)
    && !!place.source && typeof place.source.provider === 'string' && !!place.source.provider.trim();
}

function addCandidate(candidates: Map<string, AiStopCandidate>, place: Place): void {
  if (!candidates.has(place.id)) candidates.set(place.id, { placeId: place.id, place });
}
function requiredCandidate(candidates: Map<string, AiStopCandidate>, required: string): AiStopCandidate | undefined {
  const normalized = required.trim().toLocaleLowerCase();
  return [...candidates.values()].filter(candidate => !candidate.place.eateries).find(candidate =>
    candidate.placeId.toLocaleLowerCase() === normalized || candidate.place.name.trim().toLocaleLowerCase() === normalized);
}


function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
const SIGHTS: StopCategory[] = ['attraction', 'scenic_lookout', 'beach', 'photography'];
/** Whether a place is of a kind asked for. Things to see count as one kind, and none asked for means any. */
const ofKinds = (place: Place, kinds: StopCategory[]) => !kinds.length || kinds.includes(place.category) || (SIGHTS.includes(place.category) && kinds.some(kind => SIGHTS.includes(kind)));
const MAX_PROMPT = 500;
/** The most stops found along one drive of the saved trip at a time: for each AI service asked at once, and in all. */
const MAX_ALONG_DRIVE = 10, MAX_ALONG_DRIVE_ALL = 30;
type Point = { latitude: number; longitude: number };
/** A place the traveller was already shown, not to be suggested again. */
type Shown = Point & { name: string };
/**
 * One drive of the saved trip to find stops along: the one to this stop, or to the day's end. It begins at the stop before,
 * or at an earlier one given as afterStopId (null for where the day starts), for a drive that has had stops added to it.
 */
interface Between { dayNumber: number; beforeStopId?: string; afterStopId?: string | null }
function parseBetween(value: unknown): Between {
  if (!isRecord(value) || Object.keys(value).some(key => key !== 'dayNumber' && key !== 'beforeStopId' && key !== 'afterStopId')
    || !Number.isInteger(value.dayNumber) || (value.beforeStopId !== undefined && typeof value.beforeStopId !== 'string')
    || (value.afterStopId !== undefined && value.afterStopId !== null && typeof value.afterStopId !== 'string')) throw new RequestError(tl('Validation failed'));
  return value as unknown as Between;
}
function cleanPrompt(value: unknown): string {
  if (value !== undefined && typeof value !== 'string') throw new RequestError(tl('Validation failed'));
  const prompt = (value ?? '').trim();
  if (prompt.length > MAX_PROMPT) throw new RequestError(tl('Keep the request under {max} characters.', { max: MAX_PROMPT }));
  return prompt;
}
const isPoint = (value: unknown): value is Point => isRecord(value) && Object.keys(value).every(key => key === 'latitude' || key === 'longitude')
  && typeof value.latitude === 'number' && Math.abs(value.latitude) <= 90 && typeof value.longitude === 'number' && Math.abs(value.longitude) <= 180;
const isShown = (value: unknown): value is Shown => {
  if (!isRecord(value)) return false;
  const { name, ...at } = value;
  return typeof name === 'string' && name.length <= 200 && isPoint(at);
};
/** The traveller's own words and up to 3 extra places to look for stops around (such as a day trip's destination),
 * from an optional JSON body {"prompt": "…", "near": [{latitude, longitude}]}, or one drive to find
 * stops along, as "between", or one spot to find places near, as "around". "shown" lists places to leave out. The prompt is required for a trip brief. */
async function readPrompt(req: IncomingMessage, required: boolean): Promise<{ prompt: string; near: Point[]; between?: Between; around?: Point; shown: Shown[] }> {
  if (!required && !req.headers['content-type']) return { prompt: '', near: [], shown: [] };
  const body = await readApplyBody(req);
  if (Object.keys(body).some(key => key !== 'prompt' && (required || (key !== 'near' && key !== 'between' && key !== 'around' && key !== 'shown')))
    || (body.around !== undefined && (body.between !== undefined || !isPoint(body.around)))
    || (body.shown !== undefined && !(Array.isArray(body.shown) && body.shown.length <= 200 && body.shown.every(isShown)))
    || (body.near !== undefined && !(Array.isArray(body.near) && body.near.length <= 3 && body.near.every(isPoint)))) throw new RequestError(tl('Validation failed'));
  const prompt = cleanPrompt(body.prompt);
  if (required && !prompt) throw new RequestError(tl('Describe the trip you want.'));
  return { prompt, near: (body.near as Point[] | undefined) ?? [], shown: (body.shown as Shown[] | undefined) ?? [], ...(body.between !== undefined ? { between: parseBetween(body.between) } : {}), ...(body.around !== undefined ? { around: body.around as Point } : {}) };
}
/** What the request asks for, with the places it names found on the map. Places the trip already goes to are left out. */
async function readRequest(prompt: string, providers: ItinerarySuggestionProviders, ends: Location[], savedStops: Stop[]): Promise<{ brief?: TripBrief; destinations: Place[]; alreadyOnTrip: Stop[]; warnings: string[] }> {
  if (!prompt || !providers.itinerary?.brief) return { destinations: [], alreadyOnTrip: [], warnings: [] };
  let brief: TripBrief;
  try { brief = await providers.itinerary.brief(prompt); }
  catch (error) {
    logProviderFailure('AI ideas, reading the request', error);
    return { destinations: [], alreadyOnTrip: [], warnings: [tl('The AI service couldn’t pick out the places in your request, so check that the stops are where you asked.')] };
  }
  const destinations: Place[] = [];
  const alreadyOnTrip: Stop[] = [];
  const warnings: string[] = [];
  for (const query of brief.visit) {
    // A stop is found by its name first, since the map may have the same town a little way off.
    const named = savedStops.find(stop => stop.name.trim().toLocaleLowerCase() === query.split(',')[0].trim().toLocaleLowerCase());
    if (named) { alreadyOnTrip.push(named); continue; }
    let found: GeocodedLocation | undefined;
    try { found = (await providers.geocoding?.search({ query, limit: 1 }))?.data[0]; }
    catch (error) { logProviderFailure('AI ideas, finding a place', error); }
    if (!found) { warnings.push(tl('Couldn’t find {place} on the map, so there may be no stops there. Name a town or landmark near it.', { place: query })); continue; }
    const { openingHours, ...location } = found;
    const near = (other: Location) => straightLineMetres(other, location) < 1000;
    const saved = savedStops.find(stop => near(stop.location));
    if (saved) { alreadyOnTrip.push(saved); continue; }
    // "Head north from Ballarat" names the town the trip starts in, which can be a few kilometres from home.
    if (brief.heading && ends[0] && straightLineMetres(ends[0], location) < 10_000) continue;
    if ([...ends, ...destinations.map(place => place.location)].some(near)) continue;
    const id = 'geocoded:' + (location.providerPlaceId ?? location.latitude + ',' + location.longitude);
    destinations.push({ id, name: (location.label.split(',')[0].trim() || query).slice(0, 120), category: 'attraction', location, ...(openingHours ? { openingHours } : {}), source: { provider: 'geocoding' } });
  }
  return { brief, destinations, alreadyOnTrip, warnings };
}
/** What went wrong when the AI service gave no answer at all, for the traveller. Undefined when it did answer, but not usably. */
function aiTrouble(error: unknown): string | undefined {
  if (error instanceof Error && error.name === 'TimeoutError') return tl('The AI service took too long to answer.');
  if (!(error instanceof ProviderHttpError)) return undefined;
  if (error.status === 429) return tl('The AI service was asked too often, or its free allowance is used up.');
  if (error.status >= 500) return tl('The AI service is too busy right now.');
  return tl('The AI service refused the request (HTTP {status}). An admin can check its model and key in Admin settings.', { status: error.status });
}
/** Places the AI knows itself, each found on the map near the drive and handed to onFound as it is. An extra: without them the plan uses the places service alone. */
async function aiPlaces(providers: ItinerarySuggestionProviders, input: AiPlaceIdeasRequest, onFound: (place: Place) => void = () => {}): Promise<{ places: Place[]; notFound: string[]; trouble?: string }> {
  const { itinerary, geocoding } = providers;
  if (!itinerary?.ideas || !geocoding) return { places: [], notFound: [] };
  // Models are poor at reading positions, and then name famous places far from the road, so each point gets its town's name.
  const near = await Promise.all(input.near.map(async point => {
    try {
      const label = (await geocoding.reverse?.(point))?.data[0]?.label;
      return label ? { ...point, place: label.split(',').slice(0, 3).join(',') } : point;
    } catch (error) { logProviderFailure('AI ideas, towns along the drive', error); return point; }
  }));
  const notFound: string[] = [];
  const looking = new Map<AiPlaceIdea, Promise<Place[]>>();
  /** Looks up the ones not looked up yet, so that one AI's places don't wait for another's. */
  const lookUp = (ideas: AiPlaceIdea[]) => { for (const idea of ideas) if (!looking.has(idea)) looking.set(idea, locate(idea, looking.size)); };
  // Asked twice at most: with the places service down this is all there is, and one bad answer is common.
  let trouble: string | undefined;
  for (let tries = 0; tries < 2 && !looking.size; tries++) {
    trouble = undefined;
    try { lookUp(await itinerary.ideas({ ...input, near }, lookUp)); }
    catch (error) {
      logProviderFailure('AI ideas, places the AI knows', error);
      trouble = aiTrouble(error);
      // A busy service may answer a moment later. One that took a minute, or said no, is not asked again.
      if (trouble && !(error instanceof ProviderHttpError && error.status >= 500)) break;
      if (trouble && !tries) await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  async function locate({ name, town, category }: AiPlaceIdea, i: number): Promise<Place[]> {
    // Further away than this it is another place of the same name.
    const nearby = (found: Location) => input.near.some(point => straightLineMetres({ label: '', ...point }, found) < 100_000);
    let located: GeocodedLocation | undefined, approximate = false;
    // The town the AI gives is often not the one the map files the place under, so then the name is tried by itself.
    try {
      for (const query of town ? [name + ', ' + town, name] : [name]) {
        located = (await geocoding.search({ query, limit: 3 })).data.find(nearby);
        if (located) break;
      }
      // Small places are often missing from the map, but their town isn't.
      const near = located || !town ? undefined : (await geocoding.search({ query: town, limit: 3 })).data.find(nearby);
      if (near) {
        approximate = true;
        // Half a kilometre off, each its own way, so that several near one town don't hide each other.
        const turn = i / 24 * 2 * Math.PI, off = 0.0045 * (1 + Math.floor(i / 24) / 2);
        located = { label: near.label, latitude: near.latitude + Math.cos(turn) * off, longitude: near.longitude + Math.sin(turn) * off / Math.cos(near.latitude * Math.PI / 180) };
      }
    } catch (error) { logProviderFailure('AI ideas, finding a place the AI knows', error); }
    if (!located) { notFound.push(name); return []; }
    const { openingHours, ...location } = located;
    const id = approximate ? 'ai:' + name : 'geocoded:' + (location.providerPlaceId ?? location.latitude + ',' + location.longitude);
    const place: Place = { id, name, category, location, ...(openingHours ? { openingHours } : {}), source: { provider: 'geocoding' }, ...(approximate ? { approximate } : {}) };
    onFound(place);
    return [place];
  }
  return { places: (await Promise.all(looking.values())).flat(), notFound, ...(trouble ? { trouble } : {}) };
}
/**
 * A point on each side of the straight line between two places, so that stops can be found along two different ways.
 * shortcut: guesses the ways from the straight line, use the router's alternative routes if the stops found are too far off the road.
 */
function waysBetween(from: Point, to: Point): Point[] {
  // Closer than this, the searches around the two ends already cover the way.
  if (straightLineMetres({ label: '', ...from }, { label: '', ...to }) < 40_000) return [];
  const shrink = Math.cos((from.latitude + to.latitude) / 2 * Math.PI / 180) || 1;
  const north = to.latitude - from.latitude, east = (to.longitude - from.longitude) * shrink;
  return [0.2, -0.2].map(side => ({ latitude: from.latitude + north / 2 - east * side, longitude: from.longitude + (east / 2 + north * side) / shrink }))
    .filter(isPoint);
}
/** Whether a place lies in a direction from the start, give or take 45 degrees. */
function liesTo(direction: Direction, start: Point, place: Point): boolean {
  const turn = DIRECTIONS.indexOf(direction) * Math.PI / 4;
  const north = place.latitude - start.latitude, east = (place.longitude - start.longitude) * Math.cos(start.latitude * Math.PI / 180);
  return north * Math.cos(turn) + east * Math.sin(turn) >= Math.hypot(north, east) * Math.SQRT1_2;
}
/** Up to 5 points in a direction from the start, the last one at the full distance, to search around. */
function pointsAhead({ direction, aboutKm }: Heading, start: Point): Point[] {
  const turn = DIRECTIONS.indexOf(direction) * Math.PI / 4, count = Math.min(5, Math.ceil(aboutKm / 35));
  return Array.from({ length: count }, (_, n) => {
    const degrees = aboutKm / 111.195 * (n + 1) / count;
    return { latitude: start.latitude + degrees * Math.cos(turn), longitude: start.longitude + degrees * Math.sin(turn) / Math.cos(start.latitude * Math.PI / 180) };
  }).filter(isPoint);
}
/** Points spread along the trip's own roads, or along the part before or after one stop. Drives not worked out yet count as straight. */
function alongTrip(store: TripStore, trip: Trip, days: TripDay[], { redoDay, kept, turn, side }: { redoDay?: number; kept: (stop: Stop) => boolean; turn?: string; side?: 'there' | 'back' }): Point[] {
  const path: Point[] = [];
  let at: { location: Location; id?: string } = { location: trip.startLocation }, turned = false;
  for (const [index, day] of days.entries()) {
    const stops = store.listDayStops(day.id).map(item => item.stop).filter(kept), legs = store.listRouteLegs(day.id);
    at = { location: day.startLocation ?? at.location };
    const end = day.endLocation ?? (index === days.length - 1 ? trip.endLocation ?? trip.startLocation : undefined);
    for (const next of [...stops, ...(end ? [{ location: end, id: undefined }] : [])]) {
      const wanted = (redoDay === undefined || day.dayNumber === redoDay) && (!side || turned === (side === 'back'));
      const geometry = legs.find(leg => leg.fromStopId === at.id && leg.toStopId === next.id)?.geometry;
      if (wanted) path.push(at.location, ...(geometry ? decodePolyline(geometry) : []), next.location);
      if (next.id && next.id === turn) turned = true;
      at = next;
    }
  }
  if (!days.length && trip.endLocation) path.push(trip.startLocation, trip.endLocation);
  return spreadAlong(path);
}
/** How far apart two records with one name can be and still be the same place. */
const sameNameMetres = (a: Place, b: Place) => a.approximate || b.approximate ? 20_000 : 2000;
/** Whether two records are of one place, which the map's services and the AI name and number in their own ways. */
function sameSpot(a: Place, b: Place): boolean {
  const metres = straightLineMetres(a.location, b.location);
  return a.id === b.id || metres < 100 || (a.name.trim().toLocaleLowerCase() === b.name.trim().toLocaleLowerCase() && metres < sameNameMetres(a, b));
}
/** Up to 5 points spread evenly along a path, to search around. */
function spreadAlong(path: Point[]): Point[] {
  const steps = path.slice(1).map((point, i) => straightLineMetres({ label: '', ...path[i] }, { label: '', ...point }));
  const total = steps.reduce((sum, step) => sum + step, 0);
  // Each search reaches 20 km around its point.
  const count = total ? Math.min(5, Math.max(1, Math.ceil(total / 35_000))) : 0;
  return Array.from({ length: count }, (_, n) => {
    let left = total * (n + 0.5) / count, i = 0;
    while (i < steps.length - 1 && left > steps[i]) left -= steps[i++];
    const share = steps[i] ? left / steps[i] : 0;
    return { latitude: path[i].latitude + (path[i + 1].latitude - path[i].latitude) * share, longitude: path[i].longitude + (path[i + 1].longitude - path[i].longitude) * share };
  });
}
/** How far a place is from a line of points in metres, and where along the line it is closest, counted in points. */
function onPath(path: Point[], place: Point): { metres: number; at: number } {
  const shrink = Math.cos(place.latitude * Math.PI / 180), scale = 111_195;
  const flat = path.map(point => [(point.longitude - place.longitude) * shrink * scale, (point.latitude - place.latitude) * scale]);
  return flat.reduce((best, [x, y], i) => {
    const [px, py] = flat[i - 1] ?? [x, y], dx = x - px, dy = y - py, length = dx * dx + dy * dy;
    const share = length ? Math.min(1, Math.max(0, -(px * dx + py * dy) / length)) : 0;
    const metres = Math.hypot(px + share * dx, py + share * dy);
    return metres < best.metres ? { metres, at: i - 1 + share } : best;
  }, { metres: Infinity, at: 0 });
}
/** The first few places of every kind in turn, so that one common kind, such as restaurants, doesn't crowd out the rest. */
function spreadKinds(places: Place[], limit: number): Place[] {
  const kinds = new Map<StopCategory, Place[]>();
  for (const place of places) kinds.set(place.category, [...(kinds.get(place.category) ?? []), place]);
  const rank = (place: Place) => kinds.get(place.category)!.indexOf(place);
  return [...places].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}
async function handleTripBrief(req: IncomingMessage, res: ServerResponse, providers: ItinerarySuggestionProviders): Promise<void> {
  if (req.method !== 'POST') { sendJson(res, 405, { error: tl('Method not allowed') }); return; }
  if (!providers.itinerary?.brief) { sendJson(res, 503, { error: tl('AI ideas aren’t set up on this server. An admin can add an AI service in Admin settings.'), notConfigured: true }); return; }
  try {
    const { prompt } = await readPrompt(req, true);
    sendJson(res, 200, { brief: await providers.itinerary.brief(prompt) });
  } catch (error) {
    if (error instanceof RequestError) sendJson(res, error.status, { error: error.message });
    else {
      logProviderFailure('AI trip brief', error);
      sendJson(res, 503, { error: aiTrouble(error) ?? tl('The AI service didn’t answer with a usable trip. Try saying where to go and for how many days.') });
    }
  }
}

async function readApplyBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(tl('Content-Type must be application/json'), 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1024 * 1024) throw new RequestError(tl('Request body is too large'), 413);
    chunks.push(buffer);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new RequestError(tl('Invalid JSON request body')); }
  if (!isRecord(parsed)) throw new RequestError(tl('Validation failed'));
  return parsed;
}

function buildApplyDays(draft: StoredSuggestionDraft, store: TripStore): ApplyItineraryDayInput[] {
  if (draft.routeVerification.status !== 'complete' || draft.daySchedules.status !== 'complete') {
    throw new RangeError('Only suggestions with complete route estimates and day schedules can be applied.');
  }
  if (draft.unresolvedRequiredStops.length) {
    throw new RangeError('Required stops must be resolved before an itinerary suggestion can be applied.');
  }
  const places = new Map(draft.candidates.map(place => [place.id, place]));
  const schedules = new Map(draft.daySchedules.days.map(day => [day.dayNumber, day.schedule]));
  const routes = new Map(draft.routeVerification.days.map(day => [day.dayNumber, day]));
  const savedDays = store.listDays(draft.tripId);
  return [...draft.suggestion.days].filter(day => draft.redoDay === undefined || day.dayNumber === draft.redoDay).sort((a, b) => a.dayNumber - b.dayNumber).map(day => {
    const schedule = schedules.get(day.dayNumber);
    const route = routes.get(day.dayNumber);
    if (!schedule || !route) throw new RangeError('A suggested day is missing its verified schedule or route.');
    const scheduledStops = new Map(schedule.stops.map(stop => [stop.stopId, stop]));
    const stops = day.placeIds.map(placeId => {
      const place = places.get(placeId);
      if (!place) throw new RangeError('A suggested place is no longer available in its draft.');
      const existingStopId = draft.existingStopIdsByPlaceId.get(placeId);
      const existingStop = existingStopId ? store.getStop(existingStopId) : undefined;
      const scheduled = scheduledStops.get(placeId);
      return {
        placeId,
        place,
        ...(existingStopId ? { existingStopId } : {}),
        durationMinutes: scheduled?.visitDurationMinutes ?? existingStop?.durationMinutes ?? draft.defaultVisitDurationMinutes,
        ...(scheduled ? { plannedArrival: scheduled.arrivalTime, plannedDeparture: scheduled.departureTime } : {}),
      };
    });
    const routeLegs = route.segments.filter(segment => segment.fromPlaceId || segment.toPlaceId).map((segment, index) => ({
      order: index + 1,
      ...(segment.fromPlaceId ? { fromPlaceId: segment.fromPlaceId } : {}),
      ...(segment.toPlaceId ? { toPlaceId: segment.toPlaceId } : {}),
      fromLocation: segment.from,
      toLocation: segment.to,
      distanceMetres: segment.distanceMetres,
      durationSeconds: segment.durationSeconds,
      provider: segment.provider,
      calculatedAt: segment.calculatedAt,
      ...(segment.geometry ? { geometry: segment.geometry } : {}),
    }));
    const existingDay = savedDays.find(item => item.dayNumber === day.dayNumber);
    return {
      dayNumber: day.dayNumber,
      startTime: schedule.startTime,
      ...(existingDay?.date ? { date: existingDay.date } : {}),
      stops,
      routeLegs,
    };
  });
}

const DRAFT_CHANGES = { 'remove-stop': ['placeId'], 'move-stop': ['placeId', 'dayNumber', 'position'], 'add-stop': ['dayNumber', 'beforePlaceId', 'prompt'] };
/** Takes a stop out of a draft, moves one, or finds one more along a drive. Each answers with a new draft in place of the old one. */
async function handleChangeDraft(req: IncomingMessage, res: ServerResponse, change: keyof typeof DRAFT_CHANGES, tripId: string, store: TripStore): Promise<void> {
  try {
    const body = await readApplyBody(req);
    const { draftId, placeId, dayNumber, position, beforePlaceId } = body;
    if (Object.keys(body).some(key => key !== 'draftId' && !DRAFT_CHANGES[change].includes(key)) || typeof draftId !== 'string'
      || (change !== 'add-stop' && typeof placeId !== 'string') || (beforePlaceId !== undefined && typeof beforePlaceId !== 'string')) throw new RequestError(tl('Validation failed'));
    const prompt = cleanPrompt(body.prompt);
    const draft = getSuggestionDraft(draftId);
    if (!draft || draft.tripId !== tripId) throw new RequestError(tl('The itinerary suggestion draft has expired or is unavailable.'), 410);
    if ((store.listRevisions(tripId)[0]?.revisionNumber ?? 0) !== draft.revisionNumber) {
      suggestionDrafts.delete(draft.id);
      throw new RequestError(tl('The trip changed after this suggestion was generated. Generate a new suggestion before applying it.'), 409);
    }
    const { days } = draft.suggestion;
    const saved = (id: string) => draft.existingStopIdsByPlaceId.has(id);
    const day = days.find(item => item.dayNumber === dayNumber && (draft.redoDay === undefined || item.dayNumber === draft.redoDay));
    let next: Record<string, unknown>;
    if (change === 'remove-stop') {
      const id = placeId as string, planned = days.flatMap(item => item.placeIds);
      if (!planned.includes(id) || (saved(id) ? !Object.hasOwn(draft.changedFrom, id) : planned.length < 2)) throw new RequestError(tl('That stop can’t be taken out of the draft.'), 422);
      next = await draft.without(id);
    } else if (change === 'move-stop') {
      const id = placeId as string, from = days.find(item => item.placeIds.includes(id));
      const others = day?.placeIds.filter(item => item !== id) ?? [];
      // A saved stop has visit marks and times kept with its day, so it changes day in the trip and not here.
      if (!from || !day || (draft.redoDay !== undefined && from !== day) || (saved(id) && from !== day)
        || !Number.isInteger(position) || (position as number) < 1 || (position as number) > others.length + 1) throw new RequestError(tl('That stop can’t be moved there.'), 422);
      const placeIds = [...others.slice(0, (position as number) - 1), id, ...others.slice((position as number) - 1)];
      const order = (ids: string[]) => ids.filter(saved).join('\n');
      next = await draft.arranged(days.map(item => item === day ? { ...item, placeIds } : { ...item, placeIds: item.placeIds.filter(other => other !== id) }), draft.reordered || order(placeIds) !== order(day.placeIds));
    } else {
      if (!day) throw new RequestError(tl('Validation failed'));
      next = await draft.withStop(day.dayNumber, beforePlaceId as string | undefined, prompt);
    }
    suggestionDrafts.delete(draft.id);
    sendJson(res, 200, next);
  } catch (error) {
    if (error instanceof RequestError) { sendJson(res, error.status, { error: error.message }); return; }
    logProviderFailure('AI ideas, changing a draft', error);
    sendJson(res, 503, { error: change === 'add-stop' ? tl('The AI or places service didn’t answer. Try again in a minute.') : tl('The draft couldn’t be worked out again. Try again in a minute.') });
  }
}

async function handleApplySuggestion(
  req: IncomingMessage,
  res: ServerResponse,
  tripId: string,
  store: TripStore,
): Promise<void> {
  let body: Record<string, unknown>;
  try { body = await readApplyBody(req); }
  catch (error) {
    if (error instanceof RequestError) sendJson(res, error.status, { error: error.message });
    else throw error;
    return;
  }
  const unknownKeys = Object.keys(body).filter(key => key !== 'draftId' && key !== 'confirmWarnings');
  if (unknownKeys.length || typeof body.draftId !== 'string' || !body.draftId.trim()
    || (body.confirmWarnings !== undefined && typeof body.confirmWarnings !== 'boolean')) {
    sendJson(res, 400, { error: tl('Validation failed') });
    return;
  }
  const draft = getSuggestionDraft(body.draftId);
  if (!draft || draft.tripId !== tripId) {
    sendJson(res, 410, { error: tl('The itinerary suggestion draft has expired or is unavailable.') });
    return;
  }
  const currentRevision = store.listRevisions(tripId)[0]?.revisionNumber ?? 0;
  if (currentRevision !== draft.revisionNumber) {
    suggestionDrafts.delete(draft.id);
    sendJson(res, 409, { error: tl('The trip changed after this suggestion was generated. Generate a new suggestion before applying it.') });
    return;
  }
  const scheduleWarnings = draft.daySchedules.days.flatMap(day => day.schedule.warnings);
  const requiresScheduleConfirmation = scheduleWarnings.some(warning =>
    warning.code === 'daily_driving_target_exceeded'
    || warning.code === 'meal_window_missed'
    || warning.code === 'meal_stop_missing');
  const requiresConfirmation = draft.routeVerification.withinDailyMax === false
    || draft.openingHoursChecks.checks.some(check => check.status === 'closed')
    || requiresScheduleConfirmation
    || (draft.routeVerification.status === 'complete' && draft.missingOvernightAccommodationDays.length > 0);
  if (requiresConfirmation && body.confirmWarnings !== true) {
    sendJson(res, 409, {
      error: tl('This suggestion has warnings that need confirmation before applying.'),
      confirmationRequired: true,
      warnings: [
        ...(draft.routeVerification.withinDailyMax === false ? [tl('The suggested itinerary exceeds the configured daily driving maximum.')] : []),
        ...draft.openingHoursChecks.warnings,
        ...draft.missingOvernightAccommodationDays.map(dayNumber => tl('No overnight accommodation is scheduled after day {dayNumber}. Add an accommodation stop before applying this itinerary.', { dayNumber })),
        ...(requiresScheduleConfirmation ? draft.daySchedules.warnings : []),
      ],
    });
    return;
  }
  try {
    const days = buildApplyDays(draft, store);
    const snapshot = store.applyItinerarySuggestion(tripId, draft.revisionNumber, days, { redoDay: draft.redoDay, reordered: draft.reordered });
    suggestionDrafts.delete(draft.id);
    sendJson(res, 200, { snapshot, appliedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) {
      sendJson(res, 422, { error: tl('The itinerary suggestion could not be applied safely.') });
      return;
    }
    throw error;
  }
}

/**
 * Builds a validated AI suggestion draft from provider-sourced places and saved stops.
 * Applying the returned draft is a separate, explicit operation.
 */
export async function handleItinerarySuggestionApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
  providers: ItinerarySuggestionProviders = {},
  /** The signed-in person, when sign-in is on: only visits on trips they can open count. */
  user?: AppUser,
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  const applyMatch = pathname.match(/^\/api\/trips\/([^/]+)\/apply-suggestion$/);
  const changeMatch = pathname.match(/^\/api\/trips\/([^/]+)\/suggest-itinerary\/(remove-stop|move-stop|add-stop)$/);
  const match = pathname.match(/^\/api\/trips\/([^/]+)\/suggest-itinerary$/);
  if (pathname === '/api/ai/trip-brief') { await handleTripBrief(req, res, providers); return true; }
  if (!match && !applyMatch && !changeMatch) return false;
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', allow: 'POST' });
    res.end(JSON.stringify({ error: tl('Method not allowed') }));
    return true;
  }
  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }

  let tripId: string;
  try { tripId = decodeURIComponent((applyMatch ?? changeMatch ?? match)![1]); }
  catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }
  const trip = store.get(tripId);
  if (!trip) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }
  if (applyMatch) {
    await handleApplySuggestion(req, res, tripId, store);
    return true;
  }
  if (changeMatch) {
    await handleChangeDraft(req, res, changeMatch[2] as keyof typeof DRAFT_CHANGES, tripId, store);
    return true;
  }
  if (!providers.places || !providers.itinerary) {
    sendJson(res, 503, { error: providers.itinerary ? tl('Places provider is not configured on this server.') : tl('AI ideas aren’t set up on this server. An admin can add an AI service in Admin settings.'), notConfigured: true });
    return true;
  }

  const { places, itinerary } = providers;
  const mostAlongDrive = Math.min(MAX_ALONG_DRIVE_ALL, MAX_ALONG_DRIVE * (itinerary.asksAtOnce ?? 1));
  let asking: 'places' | 'AI' = 'places';
  let stream: EventStream | undefined;
  let asked = '';
  let route = { from: trip.startLocation, to: trip.endLocation ?? trip.startLocation };
  /** Places sent before the plan was ready. They stay on the traveller's map, in the plan or not. */
  const early: Place[] = [];
  /** For the AI log: the places the AI named itself, and why one isn't shown. */
  const named: { places: Place[]; notFound: string[] } = { places: [], notFound: [] }, dropped = new Map<Place, string>();
  const logResult = (body: { stops?: Array<{ place: Place }>; ideas?: Array<{ place: Place }>; warnings?: string[]; error?: string }) => {
    const shown = [...new Set([...early, ...[...body.stops ?? [], ...body.ideas ?? []].map(item => item.place)])];
    const isIt = (a: Place, b: Place) => a.id === b.id || (a.name === b.name && sameSpot(a, b));
    void providers.aiLog?.({
      type: 'result', at: new Date().toISOString(), request: asked, from: route.from.label, to: route.to.label, notes: body.warnings ?? [], ...(body.error ? { error: body.error } : {}),
      suggestions: [
        ...named.places.map(place => ({ name: place.name, outcome: shown.some(other => isIt(other, place)) ? place.approximate ? tx('Shown, with its pin near the town because the map doesn’t list it') : tx('Shown')
          : dropped.get(place) ?? (shown.some(other => sameSpot(other, place)) ? tx('Not shown: the same spot as another suggestion') : tx('Not shown: not picked in the end')) })),
        ...named.notFound.map(name => ({ name, outcome: tx('Not shown: neither the place nor its town was found on the map near the drive') })),
        ...shown.filter(place => !named.places.some(other => isIt(other, place))).map(place => ({ name: place.name, outcome: tx('Shown, from the map’s own list of places') })),
      ],
    });
  };
  /** The last word on this request, whichever way it is answered. */
  const finish = (status: number, body: Parameters<typeof logResult>[0] & Record<string, unknown>) => {
    if (status !== 400) logResult(body);
    if (stream) stream.end(status === 200 ? { done: true, ...body } : body);
    else sendJson(res, status, body);
  };
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const radiusMetres = parseIntegerParameter(url, 'radiusMetres', 20_000, 100, 20_000);
    const candidateLimit = parseIntegerParameter(url, 'candidateLimit', 50, 1, 50);
    const startTime = parseStartTime(url);
    const defaultVisitDurationMinutes = parseIntegerParameter(url, 'visitDurationMinutes', 45, 0, 1440);
    const photographyVisitDurationMinutes = parseIntegerParameter(url, 'photographyVisitDurationMinutes', 60, 0, 1440);
    const redoDay = url.searchParams.has('redoDay') ? parseIntegerParameter(url, 'redoDay', 1, 1, 366) : undefined;
    // The app's own view: each new stop by itself, to be added or dismissed, and saved stops left as they are.
    const asIdeas = url.searchParams.get('as') === 'ideas';
    if (url.searchParams.has('as') && (!asIdeas || redoDay !== undefined)) throw new RequestError(tl('Validation failed'));
    const { prompt, near, between, around, shown } = await readPrompt(req, false);
    // Places for one drive or near one spot, rather than a plan for the whole trip.
    const onePart = between ?? around;
    asked = prompt;
    // Taken now, so that a draft made while someone edits the trip can't be applied over the edit.
    const revisionNumber = store.listRevisions(tripId)[0]?.revisionNumber ?? 0;
    const days = store.listDays(tripId);
    if ((onePart && redoDay !== undefined) || (around && asIdeas)) throw new RequestError(tl('Validation failed'));
    if (redoDay !== undefined && !days.some(day => day.dayNumber === redoDay)) throw new RequestError('Invalid redoDay query parameter.');
    // Redoing a day: its AI stops that nobody edited or locked are left out, to be planned afresh.
    const replaced = (day: TripDay, { association, stop }: { association: TripDayStop; stop: Stop }) => day.dayNumber === redoDay && stop.origin === 'generated' && !association.locked;
    const savedStops = days.flatMap(day => store.listDayStops(day.id).filter(item => !replaced(day, item)).map(item => item.stop));
    if ((asIdeas || onePart) && /\btext\/event-stream\b/.test(req.headers.accept ?? '')) stream = openStream(res);
    const exclusions = trip.preferences.exclusions;
    const visitsElsewhere = visitedElsewhere(store, tripId, user);
    const earlierVisit = (place: Place) => visitsElsewhere({ placeId: place.id, name: place.name, location: place.location });
    const usualMinutes = (place: Place) => MEAL_MINUTES[place.category] ?? (place.category === 'photography' ? photographyVisitDurationMinutes : defaultVisitDurationMinutes);
    const shownBefore = (place: Place) => shown.some(item => sameSpot({ ...place, id: '', name: item.name, location: { label: '', latitude: item.latitude, longitude: item.longitude } }, place));
    const showEarly = (place: Place, minutes?: number) => {
      if (!stream || shownBefore(place) || [...early, ...savedStops.map(stop => savedStopCandidate(stop).place)].some(other => sameSpot(other, place))) return;
      early.push(place);
      const visit = earlierVisit(place);
      stream.send({ idea: { place, durationMinutes: minutes ?? usualMinutes(place), ...(visit ? { visitedBefore: visit } : {}) } });
    };
    const onlyKnown = () => tl('The places service didn’t answer, so these are only places the AI knows itself. Try again in a few minutes for more.');
    const unplaced = (names: string[]) => new RequestError(tl('The places service didn’t answer, and the AI’s own suggestions couldn’t be placed on the map nearby: {places}. Search for one by name in Add stop, or try again in a few minutes.', { places: names.join(', ') }), 503);
    const neither = (trouble: string) => new RequestError(trouble + ' ' + tl('The places service didn’t answer either, so there is nothing to show. Try again in a few minutes.'), 503);
    const { brief, destinations, alreadyOnTrip, warnings: requestWarnings } = await readRequest(onePart ? '' : prompt, providers, [
      trip.startLocation, trip.endLocation, ...days.flatMap(day => [day.startLocation, day.endLocation]),
    ].filter(location => location !== undefined), savedStops);
    // "On the way back" is back from the place named, else from the stop furthest from the start.
    const farthest = [...savedStops].sort((a, b) => straightLineMetres(trip.startLocation, b.location) - straightLineMetres(trip.startLocation, a.location))[0];
    const loop = !trip.endLocation || straightLineMetres(trip.startLocation, trip.endLocation) < 1000;
    // A round trip of several days spends one night at the place it goes to (see addTripDays in web/app.js).
    const nights = loop && redoDay === undefined && !onePart ? days.slice(0, -1).filter(day => day.endLocation) : [];
    const night = nights.length === 1 && brief?.where !== 'there' && brief?.where !== 'back' ? nights[0] : undefined;
    const farAs = (location?: Location) => location ? straightLineMetres(trip.startLocation, location) : 0;
    // A trip that already goes somewhere that way is followed along its own roads instead.
    const goesThere = !!brief?.heading && !!farthest && farAs(farthest.location) > 40_000 && liesTo(brief.heading, trip.startLocation, farthest.location);
    let heading: Heading | undefined;
    if (brief?.heading && loop && redoDay === undefined && !onePart && !nights.length && !destinations.length && !goesThere) {
      const tripDays = Math.max(1, days.length, trip.startDate || savedStops.length ? 0 : brief.days), { driving } = brief;
      // As far out as the time asked for takes, or half the trip's usual driving, on roads a third longer than the straight line at 70 km/h.
      const minutes = !driving ? trip.preferences.dailyDrivingTargetMinutes * tripDays / 2 : driving.per === 'out' ? driving.minutes : driving.minutes * (driving.per === 'day' ? tripDays : 1) / 2;
      const within = (km: number) => Math.round(Math.min(400, Math.max(driving ? 20 : 40, km)));
      heading = { direction: brief.heading, aboutKm: within(minutes / 60 * 70 / 1.3) };
      // A time asked for is held against the real road there. An extra: without an answer the guess stands.
      if (driving && providers.routing) try {
        const drive = await estimateSegment(trip, providers.routing, trip.startLocation, { label: '', ...pointsAhead(heading, trip.startLocation).at(-1)! });
        // Within limits, since a point in the sea is routed to the nearest road, which can be far from it.
        if (drive) heading.aboutKm = within(heading.aboutKm * Math.min(1.5, Math.max(0.5, minutes * 60 / drive.durationSeconds)));
      } catch (error) { logProviderFailure('AI ideas, how far the time asked for goes', error); }
    }
    const offCourse = (place: Place) => !!heading && (farAs(place.location) < 10_000 || !liesTo(heading.direction, trip.startLocation, place.location));
    // The first plan of a round trip comes back another way, unless the request says otherwise or is about something else.
    const byDefault = !heading && loop && redoDay === undefined && !onePart && savedStops.length <= (night ? 0 : 1) && !brief?.sameWayBack
      && (!brief?.where || brief.where === 'both') && (!brief?.kinds.length || brief.kinds.some(kind => SIGHTS.includes(kind)));
    const turnDay = byDefault || brief?.differentWayBack ? night : undefined;
    const onlyStop = byDefault && !turnDay ? savedStops[0] : undefined;
    // A place named for a stop on the way isn't where a round trip turns back.
    const turningStop = onlyStop && farAs(onlyStop.location) > farAs(destinations[0]?.location) ? onlyStop
      : destinations.length || turnDay || heading ? undefined : alreadyOnTrip[0] ?? (brief?.where || brief?.differentWayBack ? farthest : undefined);
    const turningPlace = turnDay ? undefined : turningStop ? savedStopCandidate(turningStop).placeId : destinations[0]?.id;
    const turningPoint = turnDay?.endLocation ?? turningStop?.location ?? destinations[0]?.location;
    const ways = turningPoint ? waysBetween(trip.startLocation, turningPoint) : [];
    const differentWayBack = !!turningPoint && (!!brief?.differentWayBack || (byDefault && ways.length > 0));
    const side = turningPlace && (brief?.where === 'there' || brief?.where === 'back') ? brief.where : undefined;

    // Where to look for stops, most important first: the places asked for and two ways to the first of them, or along the trip's own roads.
    const centers = new Map<string, Point & { area?: AiStopCandidate['area'] }>();
    const addCenter = (location: Point | undefined, area?: AiStopCandidate['area']) => {
      const key = location && location.latitude + ',' + location.longitude;
      if (key && !centers.has(key)) centers.set(key, { latitude: location.latitude, longitude: location.longitude, ...(area ? { area } : {}) });
    };
    if ((destinations.length || (byDefault && differentWayBack)) && !side) addCenter(trip.startLocation, 'start');
    for (const place of destinations) addCenter(place.location, 'destination');
    if (heading) for (const point of pointsAhead(heading, trip.startLocation)) addCenter(point);
    else if (turningPoint && (destinations.length || differentWayBack)) {
      ways.forEach((point, i) => addCenter(point, i ? 'way 2' : 'way 1'));
      if (byDefault) addCenter(turningPoint, 'destination');
    }
    else if (alreadyOnTrip.length && brief?.where === 'at') for (const stop of alreadyOnTrip) addCenter(stop.location);
    else {
      if (!side) addCenter(trip.startLocation);
      for (const point of alongTrip(store, trip, days, { redoDay, kept: item => savedStops.some(stop => stop.id === item.id), turn: turningStop?.id, side })) addCenter(point);
    }
    if (!side && !heading) for (const location of [...days.flatMap(day => [day.startLocation, day.endLocation]), trip.endLocation]) addCenter(location);
    for (const point of near) addCenter(point);
    // Stops along one drive or near one spot have their own search, in findAlong.
    const searchCenters = onePart ? [] : [...centers.values()].slice(0, 6);
    const candidates = new Map<string, AiStopCandidate>();
    const candidateSources: ProviderMetadata[] = [];
    const perCenterLimit = Math.max(1, Math.ceil(candidateLimit / searchCenters.length));
    // A trip with no stops yet can be made as long as the request says.
    const dayCount = trip.startDate ? 0 : savedStops.length || redoDay !== undefined ? days.length : Math.max(days.length, brief?.days ?? 0);
    const isMultiDay = Math.max(days.length, dayCount) > 1 || Boolean(trip.startDate && trip.endDate && trip.startDate !== trip.endDate);
    const kinds = brief?.kinds ?? [];
    const isSight = (kind: StopCategory) => SIGHTS.includes(kind);
    // Asked to add something to a trip that has stops, the draft adds that and not meals nobody mentioned.
    const addMeals = !savedStops.length || redoDay !== undefined || !kinds.length || kinds.some(kind => !isSight(kind));
    const searchCategories = [...new Set<StopCategory>([
      ...kinds,
      // Few places are marked as lookouts, so other things worth seeing are looked for too.
      ...(kinds.some(isSight) ? ['scenic_lookout', 'photography'] as const : []),
      ...(isMultiDay ? ['accommodation' as const] : []),
      ...(trip.preferences.interests.length || kinds.length ? [] : ['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe'] as const),
      ...(addMeals ? ['lunch', 'dinner'] as const : []),
    ])];

    // The place asked for is certain; the AI's own are good by themselves, and the plan then says when. Meals and beds depend on the plan.
    for (const place of destinations) showEarly(place, brief?.stayMinutes);
    const showOwn = (place: Place) => {
      if (isValidPlace(place) && !excluded(place, exclusions) && !offCourse(place) && !MEAL_MINUTES[place.category] && ofKinds(place, kinds) && (kinds.length || place.category !== 'accommodation')
        && searchCenters.some(center => straightLineMetres({ label: '', ...center }, place.location) < 30_000)) showEarly(place);
    };
    const askOwn = (unsuitable?: AiPlaceIdeasRequest['unsuitable']) => aiPlaces(providers, {
      ...(prompt ? { request: prompt } : {}),
      start: trip.startLocation, end: trip.endLocation ?? trip.startLocation,
      goingTo: [...new Set([...(differentWayBack ? [turningStop?.name ?? turningPoint!.label] : []), ...destinations.map(place => place.name), ...alreadyOnTrip.map(stop => stop.name)])], alreadyOnTrip: [...savedStops, ...shown].map(stop => stop.name),
      near: searchCenters.map(({ latitude, longitude }) => ({ latitude, longitude })),
      kinds, interests: trip.preferences.interests, exclusions,
      days: Math.max(1, dayCount, days.length),
      ...(heading ? { heading } : {}), ...(unsuitable ? { unsuitable } : {}),
    }, showOwn);
    const ownPlaces = onePart ? { places: [], notFound: [], trouble: undefined } : askOwn().then(async own => {
      // All of them the wrong way: the AI is told so, and tries once more.
      if (!own.places.length || !own.places.every(offCourse) || stream?.closed) return own;
      const again = await askOwn(own.places.map(place => ({ name: place.name, why: `not ${heading!.direction} of the start, or too close to it` })));
      return { ...again, places: [...own.places, ...again.places], notFound: [...own.notFound, ...again.notFound] };
    });
    let searchError: unknown;
    const found = await Promise.all(searchCenters.map(async ({ area, ...near }) => {
      try {
        // As many as the service gives, so that spreadKinds has more than a town's restaurants to choose from.
        const search = { query: '', near, radiusMetres, interests: trip.preferences.interests, categories: [...searchCategories], limit: 50 };
        return { area, response: await searchPlaces(places, search, addMeals) };
      } catch (error) {
        logProviderFailure('AI ideas, places', error);
        searchError = error;
        return undefined;
      }
    }));
    const { places: known, notFound, trouble } = await ownPlaces;
    named.places.push(...known); named.notFound.push(...notFound);
    // A plan can be made from part of the drive, or from the AI's own places alone, and says so; with nothing found anywhere there is no plan.
    if (searchError && !found.some(Boolean) && !known.length && !destinations.length) throw notFound.length ? unplaced(notFound) : trouble ? neither(trouble) : searchError;
    if (searchError) requestWarnings.push(!found.some(Boolean) ? onlyKnown() : tl('The places service didn’t answer for part of the drive, so stops may be missing there. Try again in a few minutes.'));
    for (const place of destinations) candidates.set(place.id, { placeId: place.id, place, area: 'destination' });
    for (const item of found) {
      if (!item) continue;
      candidateSources.push(item.response.metadata);
      const eligible = item.response.data.filter(place => isValidPlace(place) && !excluded(place, exclusions) && !offCourse(place) && !candidates.has(place.id) && !shownBefore(place))
        // Somewhere new first, so that places already visited are the ones left off a full list.
        .sort((a, b) => Number(!!earlierVisit(a)) - Number(!!earlierVisit(b)));
      // A few towns to eat in come on top, since they are what a meal is planned in first.
      const towns = eligible.filter(place => place.eateries).slice(0, 4);
      for (const place of [...towns, ...spreadKinds(eligible.filter(place => !place.eateries), perCenterLimit)]) candidates.set(place.id, { placeId: place.id, place, ...(item.area ? { area: item.area } : {}) });
    }

    for (const place of known) {
      const unfit = !isValidPlace(place) ? tx('Not shown: not a usable place') : excluded(place, exclusions) ? tx('Not shown: on the trip’s list of things to avoid')
        : offCourse(place) ? tx('Not shown: not in the direction you asked for, or too close to the start') : shownBefore(place) ? tx('Not shown: already shown before') : !addMeals && !isSight(place.category) ? tx('Not shown: not the kind of stop asked for') : undefined;
      if (unfit) { dropped.set(place, unfit); continue; }
      const near = (other: Location) => straightLineMetres(other, place.location);
      const sameName = (name: string) => name.trim().toLocaleLowerCase() === place.name.toLocaleLowerCase();
      if (savedStops.some(stop => near(stop.location) < 100 || (sameName(stop.name) && near(stop.location) < 2000))) { dropped.set(place, tx('Not shown: already on the trip')); continue; }
      // The places service's own record is kept when it has the place too, since it may have opening hours.
      const listed = candidates.get(place.id) ?? [...candidates.values()].find(item => !item.place.eateries && sameName(item.place.name) && near(item.place.location) < sameNameMetres(item.place, place));
      if (listed) { candidates.set(listed.placeId, { ...listed, yourIdea: true }); continue; }
      const area = searchCenters.reduce((best, center) => near({ label: '', ...center }) < near({ label: '', ...best }) ? center : best).area;
      candidates.set(place.id, { placeId: place.id, place, ...(area ? { area } : {}), yourIdea: true });
    }

    const requiredPlaceIds: string[] = destinations.map(place => place.id);
    const savedStopDurations = new Map<string, number>();
    const existingStopIdsByPlaceId = new Map<string, string>();
    const lockedStops: AiItineraryRequest['lockedStops'] = [];
    for (const day of days) {
      for (const { association, stop } of store.listDayStops(day.id)) {
        if (replaced(day, { association, stop })) continue;
        const candidate = savedStopCandidate(stop);
        if (existingStopIdsByPlaceId.has(candidate.placeId)) {
          finish(422, { error: tl('The saved itinerary contains duplicate place references that cannot be safely regenerated.') });
          return true;
        }
        candidates.set(candidate.placeId, candidate);
        savedStopDurations.set(candidate.placeId, stop.durationMinutes);
        existingStopIdsByPlaceId.set(candidate.placeId, stop.id);
        // Preserve every existing stop at its current day and position when a suggestion is applied.
        if (!requiredPlaceIds.includes(candidate.placeId)) requiredPlaceIds.push(candidate.placeId);
        lockedStops.push({ placeId: candidate.placeId, dayNumber: day.dayNumber, order: association.order, minutes: stop.durationMinutes });
      }
    }

    const unresolvedRequiredStops: string[] = [];
    let requiredLookups = 0;
    for (const required of onePart ? [] : trip.preferences.requiredStops) {
      let candidate = requiredCandidate(candidates, required);
      if (!candidate) {
        for (const near of searchCenters) {
          if (requiredLookups >= 10) break;
          requiredLookups++;
          const response = await providers.places.search({ query: required, near, radiusMetres, limit: 10 }).catch(error => { logProviderFailure('AI ideas, required stops', error); });
          // Without an answer the stop is named in the notes, and the rest of the plan goes on.
          if (!response) { requiredLookups = 10; break; }
          if (!isProviderResponse(response) || !Array.isArray(response.data)) throw new Error('Places provider returned an invalid response envelope.');
          candidateSources.push(response.metadata);
          for (const place of response.data) {
            if (isValidPlace(place) && !excluded(place, exclusions)) addCandidate(candidates, place);
          }
          candidate = requiredCandidate(candidates, required);
          if (candidate) break;
        }
      }
      if (candidate) {
        if (!requiredPlaceIds.includes(candidate.placeId)) requiredPlaceIds.push(candidate.placeId);
      } else unresolvedRequiredStops.push(required);
    }

    if (candidates.size === 0 && !onePart) {
      finish(422, { error: tl('No eligible place candidates were found for this trip.'), warnings: [tl('No eligible place candidates were found for this trip.')] });
      return true;
    }
    if (candidates.size > 100 || lockedStops.length > 100) {
      finish(422, { error: tl('The existing itinerary contains too many stops to generate safely in one request.'), warnings: [tl('The existing itinerary contains too many stops to generate safely in one request.')] });
      return true;
    }

    // Places visited on another trip go last and are marked, so the AI picks them less often. Stops that must stay are not.
    const visitedBefore: Record<string, EarlierVisit> = {};
    for (const { placeId, place } of candidates.values()) {
      const visit = earlierVisit(place);
      if (visit) visitedBefore[placeId] = visit;
    }
    const lessLikely = (placeId: string) => placeId in visitedBefore && !requiredPlaceIds.includes(placeId);

    // A time in the request is when they set off; otherwise each day has its own start, or the usual one.
    const setsOff = redoDay ?? 1;
    const startOf = (dayNumber: number) => (dayNumber === setsOff ? brief?.startTime : undefined) ?? days.find(day => day.dayNumber === dayNumber)?.startTime ?? startTime;
    // How long the traveller means to stay at the place they are going to, unless it is saved with its own time.
    // The AI may give any stop a length, and what the request says about the place it goes to wins over that. New meals always take MEAL_MINUTES.
    const durations = (stays: Array<[string, number]>) => new Map([
      ...savedStopDurations, ...stays.filter(([id]) => savedStopDurations.has(id) || !MEAL_MINUTES[candidates.get(id)!.place.category]), ...(brief?.stayMinutes && destinations.length ? [[destinations[0].id, brief.stayMinutes] as const] : []),
    ]);
    const verify = (suggestion: AiItinerarySuggestion) => verifySuggestionRoutes(trip, days, suggestion, [...candidates.values()].map(candidate => candidate.place), providers.routing);
    let suggestionMetadata: ProviderMetadata | undefined;
    // Places taken out of the draft aren't offered for it again.
    const turnedDown = new Set<string>();
    /**
     * Finds stops along a drive, best first: the AI picks from what is on the road or a short way off it, and what was asked for comes first.
     * With around set there is no drive: the path is that one spot, and radiusMetres says how far from it to look.
     * Answering as a stream, the places the AI knows are shown as they are found, and it picks from the rest only to make up the number.
     */
    const findAlong = async (planned: Place[], drive: { from: Location; to: Location; path: Point[]; durationSeconds: number }, prompt: string, most: number): Promise<Array<{ place: Place; minutes?: number }>> => {
      route = drive;
      const { brief, destinations, warnings } = await readRequest(prompt, around ? { itinerary } : providers, [], []); // the spot says where, so names aren't looked up
      if (!around && brief && warnings.length) throw new RequestError(warnings[0], 422);
      const kinds = brief?.kinds ?? [], wantsMeal = kinds.includes('lunch') || kinds.includes('dinner');
      const path: Point[] = around ? drive.path : destinations.length ? [destinations[0].location] : [drive.from, ...drive.path, drive.to];
      const metres = (a: Point, b: Point) => straightLineMetres({ label: '', ...a }, { label: '', ...b });
      const same = sameSpot;
      const length = metres(drive.from, drive.to);
      // How far off the road is still a small detour: less on a short drive.
      const detour = around ? radiusMetres : destinations.length ? 5_000 : Math.min(10_000, Math.max(2_000, length / 4));
      /** Why a place doesn't suit this drive, as the AI log says it. */
      const unfit = (place: Place, off = detour, ends = length / 10): string | undefined => {
        if (!isValidPlace(place)) return tx('Not shown: not a usable place');
        if (excluded(place, exclusions)) return tx('Not shown: on the trip’s list of things to avoid');
        if (turnedDown.has(place.id) || shownBefore(place)) return tx('Not shown: already shown before');
        if ((place.category === 'accommodation' && !kinds.includes('accommodation')) || (!wantsMeal && (place.category === 'lunch' || place.category === 'dinner'))) return tx('Not shown: not the kind of stop asked for');
        if (planned.some(other => same(other, place))) return tx('Not shown: already on the trip');
        // Along the drive, and not back in the town at either end of it.
        if (!destinations.length && Math.min(metres(drive.from, place.location), metres(drive.to, place.location)) <= ends) return tx('Not shown: too close to the start or end of the drive');
        const away = onPath(path, place.location).metres;
        return away <= off ? undefined : around ? tx('Not shown: {km} km from the spot, too far', { km: Math.round(away / 1000) }) : tx('Not shown: {km} km from the road, too far', { km: Math.round(away / 1000) });
      };
      // The AI chose these for this drive, and there are few, so they may be further off the road and nearer its ends.
      const unfitOwn = (place: Place) => unfit(place, Math.max(detour, Math.min(25_000, length / 4)), Math.min(length / 10, 5_000));
      const suitsOwn = (place: Place) => !unfitOwn(place);
      const limit = trip.preferences.maxLegMinutes, driveMinutes = Math.round(drive.durationSeconds / 60);
      const tooLong = limit !== undefined && drive.durationSeconds > limit * 60;
      // One stop can break this drive up, but only near its middle: the middle third at least, since a drive just under twice the limit leaves no room.
      const breaksUp = ({ location }: Place) => {
        if (!tooLong || driveMinutes > limit * 2) return true;
        const furthest = Math.max(limit / driveMinutes, 2 / 3), before = metres(drive.from, location), share = before / (before + metres(location, drive.to));
        return share <= furthest && share >= 1 - furthest;
      };
      let choices: Array<{ place: Place; minutes?: number }>;
      // A place named, and not just a town to look for something in.
      if (destinations.length && !kinds.length) choices = [{ place: destinations[0], minutes: brief?.stayMinutes }];
      else {
        const near = destinations.length || around ? path.map(({ latitude, longitude }) => ({ latitude, longitude })) : spreadAlong(path);
        const categories = [...new Set<StopCategory>(kinds.length ? [...kinds, ...(kinds.some(isSight) ? ['scenic_lookout', 'photography'] as const : [])] : ['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe'])];
        const preferences = { ...trip.preferences, requiredStops: [] };
        const askAi = (unsuitable?: AiPlaceIdeasRequest['unsuitable']) => aiPlaces(providers, {
            ...(prompt ? { request: prompt } : {}), start: drive.from, end: drive.to, goingTo: [], alreadyOnTrip: [...[...planned, ...shown].map(place => place.name), ...[...turnedDown].flatMap(id => candidates.get(id)?.place.name ?? [])],
            near, kinds, interests: preferences.interests, exclusions: preferences.exclusions, days: 1,
            ...(around ? { withinKm: Math.ceil(radiusMetres / 1000) } : destinations.length ? {} : { onTheWay: true as const }), ...(unsuitable ? { unsuitable } : {}),
          }, place => { if (early.length < most && suitsOwn(place) && !MEAL_MINUTES[place.category] && ofKinds(place, kinds) && breaksUp(place)) showEarly(place); });
        const looking = [
          askAi(),
          ...near.map(point => searchPlaces(places, { query: '', near: point, radiusMetres: around ? radiusMetres : 20_000, interests: kinds.length ? [] : preferences.interests, categories, limit: 50 }, wantsMeal)
            .then(response => response.data, error => { logProviderFailure('AI ideas, places', error); return undefined; })),
        ] as const;
        const own = await looking[0];
        const why = (place: Place) => unfitOwn(place) ?? (breaksUp(place) ? undefined : tx('Not shown: not near the middle of the drive'));
        // None of them any good: the AI is told what was wrong with each, and tries once more.
        if ((own.places.length || own.notFound.length) && own.places.every(why) && !stream?.closed) {
          const again = await askAi([...own.places.map(place => ({ name: place.name, why: why(place)! })), ...own.notFound.map(name => ({ name, why: 'not found on the map near the drive' }))]);
          own.places.push(...again.places); own.notFound.push(...again.notFound);
        }
        named.places.push(...own.places); named.notFound.push(...own.notFound);
        for (const place of own.places) { const reason = why(place); if (reason) dropped.set(place, reason); }
        // Enough without the places service, which can take minutes to give up.
        if (early.length >= most) return early.map(place => ({ place }));
        const found = await Promise.all(looking.slice(1) as Array<Promise<Place[] | undefined>>);
        const options = new Map<string, AiStopCandidate>(), notEarly = (place: Place) => !early.some(other => same(other, place));
        for (const place of spreadKinds(found.flatMap(item => item ?? []).filter(place => !unfit(place) && notEarly(place)), 40)) options.set(place.id, { placeId: place.id, place });
        for (const place of own.places.filter(place => suitsOwn(place) && notEarly(place))) options.set(place.id, { placeId: place.id, place, yourIdea: true });
        if (!options.size && !early.length && !around) {
          // Better than nothing: the AI's own in the towns at the ends of the drive.
          const atEnds = own.places.filter((place, i) => !unfit(place, detour, -1) && ofKinds(place, kinds) && breaksUp(place) && !own.places.slice(0, i).some(other => same(other, place))).slice(0, most);
          if (atEnds.length) {
            requestWarnings.push(tl('Nothing was found on the way, so these are near the start or end of the drive.'), ...(found.some(Boolean) ? [] : [onlyKnown()]));
            return atEnds.map(place => ({ place }));
          }
        }
        const nothing = () => new RequestError(around ? tl('Nothing that suits was found around here. Ask for something else, or zoom out and select the map again to look further.') : tl('Nothing that suits was found along this drive. Ask for another kind of stop, or name a place.'), 422);
        const have = early.map(place => ({ place })), wanted = most - have.length;
        const names = [...new Set([...own.places.map(place => place.name), ...own.notFound])];
        // Counts only: the log says why nothing came up, without saying where the trip goes.
        if (!have.length) console.warn(`Trip AI ideas along a drive: the AI named ${names.length}, ${own.notFound.length} not found on the map, ${own.places.filter(place => !suitsOwn(place)).length} not along the drive; ${found.filter(Boolean).length} of ${found.length} places searches answered.`);
        if (!options.size && !have.length) throw found.some(Boolean) ? nothing() : own.places.length ? new RequestError(around ? tl('The places service didn’t answer, and none of the AI’s own suggestions are close enough: {places}. Zoom out and select the map again to look further, or try again in a few minutes.', { places: names.join(', ') }) : tl('The places service didn’t answer, and none of the AI’s own suggestions suit this drive: {places}. Say what kind of stop you want, or try again in a few minutes.', { places: names.join(', ') }), 503) : names.length ? unplaced(names) : own.trouble ? neither(own.trouble) : new RequestError(tl('The places service didn’t answer, and the AI gave no suggestions of its own. Try again in a minute.'), 503);
        if (!found.some(Boolean)) requestWarnings.push(onlyKnown());
        if (wanted <= 0 || !options.size || stream?.closed) return have;
        const outside = [...options.values()].filter(({ place }) => !breaksUp(place));
        if (outside.length < options.size) for (const { placeId } of outside) options.delete(placeId);
        const seen = (placeId: string) => !!earlierVisit(options.get(placeId)!.place);
        const input: AiItineraryRequest = {
          trip: { startLocation: drive.from, endLocation: drive.to, preferences },
          candidates: [...options.values()].map(option => seen(option.placeId) ? { ...option, visitedBefore: true as const } : option).sort((a, b) => Number(!!a.visitedBefore) - Number(!!b.visitedBefore)),
          requiredPlaceIds: [], lockedStops: [], dayCount: 1,
          request: (around ? `There is no drive to plan: name the ${wanted} best places to visit near this one spot, best first. I will pick from them, so ignore the limits on meals and on how much fits in a day. Give fewer only when fewer suit`
            : most === 1 ? 'Choose exactly one stop for this one drive, the best one for me' : `Name the ${wanted} best stops for this one drive, best first. I will pick from them, so ignore the limits on meals and on how much fits in a day. Give fewer only when fewer suit`) + ', and no meals unless I ask for one.'
            + (tooLong ? ` This drive takes about ${driveMinutes} minutes and I want to drive at most ${limit} minutes in one go, so choose stops that break it up evenly.` : '') + (prompt ? ' ' + prompt : ''),
        };
        asking = 'AI';
        const response = await itinerary.suggest(input);
        if (!isProviderResponse(response)) throw new Error('AI provider returned an invalid response envelope.');
        const validation = validateAiItinerarySuggestion(input, restoreKeptStops(input, response.data));
        if (!validation.ok) throw new Error('AI provider returned an invalid itinerary suggestion.');
        suggestionMetadata = response.metadata;
        const picks = validation.value.days.flatMap(day => day.placeIds.map(id => ({ place: options.get(id)!.place, minutes: day.stayMinutes?.[id] })));
        const asked = (place: Place) => Number(kinds.includes(place.category));
        choices = picks.sort((a, b) => asked(b.place) - asked(a.place)).filter(({ place }, i) => !picks.slice(0, i).some(other => same(other.place, place))).slice(0, wanted);
        if (!choices.length && !have.length) throw nothing();
        choices = [...have, ...choices];
      }
      const already = choices.find(({ place }) => planned.some(other => other.id === place.id));
      if (already) throw new RequestError(tl('{place} is already in the plan.', { place: already.place.name }), 422);
      return choices.map(({ place, minutes }) => ({
        place: place.category === 'lunch' || place.category === 'dinner' ? asMeal(place, kinds.includes('dinner') && !kinds.includes('lunch') ? 'dinner' : 'lunch') : place, minutes,
      }));
    };
    // In the order they are to be shown.
    const answerStops = (found: Array<{ place: Place; minutes?: number }>) => finish(200, { stops: found.map(({ place, minutes }) => ({
      place,
      durationMinutes: MEAL_MINUTES[place.category] ?? minutes ?? usualMinutes(place),
      ...(earlierVisit(place) ? { visitedBefore: earlierVisit(place) } : {}),
    })), warnings: requestWarnings });
    if (around) {
      const spot = { ...around, label: around.latitude.toFixed(4) + ', ' + around.longitude.toFixed(4) };
      answerStops(await findAlong(savedStops.map(stop => savedStopCandidate(stop).place), { from: spot, to: spot, path: [spot], durationSeconds: 0 }, prompt, mostAlongDrive));
      return true;
    }
    if (between) {
      const day = days.find(item => item.dayNumber === between.dayNumber);
      const stops = day ? store.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).map(item => item.stop) : [];
      const beforeStop = stops.find(stop => stop.id === between.beforeStopId);
      const to = between.beforeStopId === undefined ? stops.length : stops.indexOf(beforeStop!);
      const from = between.afterStopId === undefined ? to - 1 : between.afterStopId === null ? -1 : stops.findIndex(stop => stop.id === between.afterStopId);
      const legs = day ? store.listRouteLegs(day.id) : [];
      // The saved drives, so that a road picked under Other routes is the one looked along.
      const drives = to < 0 || from >= to || (between.afterStopId && from < 0) ? []
        : Array.from({ length: to - from }, (_, i) => legs.find(leg => leg.fromStopId === stops[from + i]?.id && leg.toStopId === stops[from + i + 1]?.id));
      if (!drives.length || !drives.every(leg => leg !== undefined)) throw new RequestError(tl('That drive isn’t part of the trip any more. Reload the page and try again.'), 422);
      const path = drives.flatMap(leg => leg.geometry ? decodePolyline(leg.geometry) : [leg.fromLocation, leg.toLocation]);
      const found = await findAlong(savedStops.map(stop => savedStopCandidate(stop).place), {
        from: drives[0].fromLocation, to: drives.at(-1)!.toLocation, path,
        // A drive that has stops in it already isn't broken up at its middle.
        durationSeconds: drives.length === 1 ? drives[0].durationSeconds : 0,
      }, prompt, mostAlongDrive);
      // In the order the drive reaches them, which is the order they are added in.
      answerStops(found.sort((a, b) => onPath(path, a.place.location).at - onPath(path, b.place.location).at));
      return true;
    }
    const input: AiItineraryRequest = {
      trip: {
        ...(trip.startDate ? { startDate: trip.startDate } : {}),
        ...(trip.endDate ? { endDate: trip.endDate } : {}),
        startLocation: trip.startLocation,
        ...(trip.endLocation ? { endLocation: trip.endLocation } : {}),
        preferences: trip.preferences,
      },
      candidates: [
        ...[...candidates.values()].filter(({ placeId }) => !lessLikely(placeId)),
        ...[...candidates.values()].filter(({ placeId }) => lessLikely(placeId)).map(candidate => ({ ...candidate, visitedBefore: true as const })),
      ],
      requiredPlaceIds,
      lockedStops,
      ...(redoDay !== undefined ? { flexibleDay: redoDay } : {}),
      ...(dayCount ? { dayCount } : {}),
      ...(destinations.length ? { destinations: destinations.map(place => place.id) } : {}),
      ...(heading ? { heading } : {}),
      ...(differentWayBack ? { turnsBackAt: { label: turningStop?.name ?? turningPoint!.label, ...(turnDay ? { afterDay: turnDay.dayNumber } : {}) } } : {}),
      ...(prompt ? { request: prompt } : {}),
    };
    asking = 'AI';
    if (stream?.closed) { finish(499, { error: tx('Stopped before the plan was finished.') }); return true; }
    const response = await itinerary.suggest(input);
    if (!isProviderResponse(response)) throw new Error('AI provider returned an invalid response envelope.');
    // Redoing a day: every other day stays exactly as saved, whatever the model returned for it.
    const suggested = redoDay === undefined || !isRecord(response.data) || !Array.isArray(response.data.days) ? response.data : {
      ...response.data,
      days: response.data.days.map((day: unknown) => !isRecord(day) || day.dayNumber === redoDay ? day : {
        ...day, placeIds: lockedStops.filter(stop => stop.dayNumber === day.dayNumber).sort((a, b) => a.order - b.order).map(stop => stop.placeId),
      }),
    };
    const validation = validateAiItinerarySuggestion(input, restoreKeptStops(input, suggested));
    if (!validation.ok || validation.value.days.length === 0 || validation.value.days.every(day => day.placeIds.length === 0)) {
      throw new Error('AI provider returned an invalid or empty itinerary suggestion.');
    }
    if (redoDay !== undefined && !validation.value.days.some(day => day.dayNumber === redoDay)) throw new Error('AI provider left out the day being redone.');
    suggestionMetadata = response.metadata;
    const aiStays = validation.value.days.filter(day => redoDay === undefined || day.dayNumber === redoDay).flatMap(day => Object.entries(day.stayMinutes ?? {}))
      .filter(([id]) => !asIdeas || !savedStopDurations.has(id));
    const plannedDurations = durations(aiStays);
    // A day the AI gave nothing for still has its drive, and stops can be moved to it.
    const planned = [...validation.value.days, ...days.filter(day => !validation.value.days.some(item => item.dayNumber === day.dayNumber)).map(day => ({ dayNumber: day.dayNumber, placeIds: [] }))]
      .sort((a, b) => a.dayNumber - b.dayNumber);
    // Models pick what is near, and a full day loses its longest detour first, so going that way needs one far stop that stays.
    let farStop: string | undefined;
    if (heading) {
      const far = (id: string) => farAs(candidates.get(id)!.place.location), isFar = (id: string) => far(id) >= heading!.aboutKm * 500;
      const wanted = (id: string) => { const { place } = candidates.get(id)!; return isFar(id) && !savedStopDurations.has(id) && (kinds.length ? ofKinds(place, kinds) : isSight(place.category)) && !MEAL_MINUTES[place.category]; };
      const furthest = (ids: string[]) => ids.filter(wanted).sort((a, b) => far(b) - far(a))[0];
      farStop = furthest(planned.flatMap(day => day.placeIds));
      if (!farStop) {
        const ids = [...candidates.keys()].filter(id => !lessLikely(id));
        farStop = furthest(ids.filter(id => candidates.get(id)!.yourIdea)) ?? furthest(ids);
        const middle = planned[Math.floor((planned.length - 1) / 2)];
        if (farStop) planned[planned.indexOf(middle)] = { ...middle, placeIds: [...middle.placeIds, farStop] };
      }
    }
    const fit = await fitDays({ ...validation.value, days: planned }, {
      trip, tripDays: days, candidates, requiredPlaceIds: farStop ? [...requiredPlaceIds, farStop] : requiredPlaceIds, lockedStops, redoDay, startTime: startOf, kinds,
      ...(differentWayBack && turningPlace ? { differentWayBackFrom: turningPlace } : {}),
      ...(turnDay ? { turnAfterDay: turnDay.dayNumber } : {}),
      ...(side ? { newStops: { place: turningPlace!, side } } : {}),
      // Nearer than this, the way there is hardly a drive.
      ...(turningPoint && turningPlace && brief?.where !== 'at' && straightLineMetres(trip.startLocation, turningPoint) > 40_000 ? { alongTheWayTo: { place: turningPlace, only: !!brief?.where } } : {}),
      addMeals,
      visitMinutes: place => plannedDurations.get(place.id) ?? usualMinutes(place),
      routes: verify,
    });
    if (asIdeas) {
      const places = [...candidates.values()].map(candidate => candidate.place);
      const schedules = buildSuggestionSchedules(startOf, defaultVisitDurationMinutes, trip, fit.suggestion, places, fit.routes, plannedDurations, photographyVisitDurationMinutes);
      const hours = schedules.status === 'complete' ? assessSuggestionOpeningHours(trip, days, fit.suggestion, places, schedules.days).checks : [];
      const ideas: Array<{ place: Place } & Record<string, unknown>> = [];
      const plan: Array<{ dayNumber: number; startTime: string; stops: Array<{ stopId: string } | { idea: number }> }> = [];
      for (const day of fit.suggestion.days) {
        const times = new Map(schedules.days.find(item => item.dayNumber === day.dayNumber)?.schedule.stops.map(stop => [stop.stopId, stop]));
        const drives = fit.routes.days.find(item => item.dayNumber === day.dayNumber)?.segments ?? [];
        const stops: Array<{ stopId: string } | { idea: number }> = [];
        for (const id of day.placeIds) {
          const stopId = existingStopIdsByPlaceId.get(id);
          if (stopId) { stops.push({ stopId }); continue; }
          const place = candidates.get(id)!.place, time = times.get(id), visit = earlierVisit(place);
          const extra = time && await extraDriving(id, drives);
          stops.push({ idea: ideas.length });
          ideas.push({
            place, dayNumber: day.dayNumber,
            durationMinutes: time?.visitDurationMinutes ?? plannedDurations.get(id) ?? usualMinutes(place),
            ...(time ? { arrivalTime: time.arrivalTime } : {}),
            ...(extra === undefined ? {} : { extraDrivingMinutes: extra }),
            ...(hours.some(check => check.placeId === id && check.status === 'closed') ? { closed: true } : {}),
            ...(visit ? { visitedBefore: visit } : {}),
          });
        }
        plan.push({ dayNumber: day.dayNumber, startTime: startOf(day.dayNumber), stops });
      }
      if (!ideas.length && !early.length) throw new RequestError([tl('Nothing new that suits was found. Name a town, or ask for another kind of stop.'), ...requestWarnings].join(' '), 422);
      for (const place of named.places) if (fit.leftOut.includes(place.name)) dropped.set(place, tx('Not shown: left out so the day isn’t too long'));
      const leftOut = fit.leftOut.filter(name => !early.some(place => place.name === name));
      finish(200, { ideas, days: plan, warnings: [
        ...requestWarnings,
        ...(notFound.length ? [tl('The AI also suggested these, but they couldn’t be found on the map near your trip: {places}.', { places: notFound.join(', ') })] : []),
        ...(leftOut.length ? [tl('Left out so the day isn’t too long: {places}.', { places: leftOut.join(', ') })] : []),
        ...(fit.noOtherWay ? [tl('No stops were found along a second way, so the drive back may use the same roads.')] : []),
        ...unresolvedRequiredStops.map(stop => tl('Required stop could not be matched to a verified place candidate: {stop}', { stop })),
        ...fit.suggestion.warnings,
        ...fit.routes.warnings,
        ...(schedules.status === 'complete' ? goldenHourWarnings(trip, days, fit.suggestion, places, schedules.days) : []),
      ] });
      return true;
    }
    /** How much longer the day's drive is with this stop than without it. An extra, so a router that fails leaves it out. */
    async function extraDriving(id: string, drives: SuggestionRouteVerification['days'][number]['segments']): Promise<number | undefined> {
      // Two stops at the same spot have no drive between them.
      const into = drives.find(leg => leg.toPlaceId === id), out = drives.find(leg => leg.fromPlaceId === id);
      if (!into || !out || !providers.routing) return undefined;
      try {
        const direct = await estimateSegment(trip!, providers.routing, into.from, out.to);
        return Math.max(0, Math.round((into.durationSeconds + out.durationSeconds - (direct?.durationSeconds ?? 0)) / 60));
      } catch (error) { logProviderFailure('AI ideas, extra driving', error); return undefined; }
    }
    // Also run again when the traveller changes the draft.
    const answer = (suggestion: AiItinerarySuggestion, routeVerification: SuggestionRouteVerification, stays: Array<[string, number]>, reordered: boolean): Record<string, unknown> => {
      const plannedDurations = durations(stays);
      const changedFrom = Object.fromEntries([...savedStopDurations].filter(([id, minutes]) => plannedDurations.get(id) !== minutes));
      const daySchedules = buildSuggestionSchedules(
        startOf, defaultVisitDurationMinutes, trip, suggestion,
        [...candidates.values()].map(candidate => candidate.place), routeVerification, plannedDurations,
        photographyVisitDurationMinutes,
      );
      const openingHoursChecks = daySchedules.status === 'complete'
        ? assessSuggestionOpeningHours(trip, days, suggestion, [...candidates.values()].map(candidate => candidate.place), daySchedules.days)
        : { status: 'unavailable' as const, checks: [], warnings: [] };
      const accommodationAvailable = [...candidates.values()].some(candidate => candidate.place.category === 'accommodation');
      const accommodationPlaceIds = new Set([...candidates.values()]
        .filter(candidate => candidate.place.category === 'accommodation')
        .map(candidate => candidate.placeId));
      const missingOvernightAccommodationDays = isMultiDay
        ? suggestion.days.slice(0, -1)
          .filter(day => (redoDay === undefined || day.dayNumber === redoDay) && !day.placeIds.some(placeId => accommodationPlaceIds.has(placeId)))
          .map(day => day.dayNumber)
        : [];
      const overnightAccommodationWarnings = missingOvernightAccommodationDays.map(dayNumber =>
        tl('No overnight accommodation is scheduled after day {dayNumber}. Add an accommodation stop before applying this itinerary.', { dayNumber }));
      const nothingNew = !Object.keys(changedFrom).length && suggestion.days.every(day => day.placeIds.every(id => existingStopIdsByPlaceId.has(id)));
      const warnings = [
        ...(nothingNew ? [tl('This draft adds nothing to your trip: no places that suit the request were found where you asked. Name a town, or ask for another kind of stop.')] : []),
        ...requestWarnings,
        ...(notFound.length ? [tl('The AI also suggested these, but they couldn’t be found on the map near your trip: {places}.', { places: notFound.join(', ') })] : []),
        ...(Object.keys(changedFrom).length ? [tl('This draft changes how long you stay at stops already on your trip. Each one shows the length it has now.')] : []),
        ...(fit.leftOut.length ? [tl('Left out so the day isn’t too long: {places}.', { places: fit.leftOut.join(', ') })] : []),
        ...(fit.noOtherWay ? [tl('No stops were found along a second way, so the drive back may use the same roads.')] : []),
        ...(isMultiDay && !accommodationAvailable ? [tl('No accommodation candidates were found for this multi-day trip; add an overnight stop manually or adjust the search area.')] : []),
        ...overnightAccommodationWarnings,
        ...suggestion.warnings,
        ...unresolvedRequiredStops.map(stop => tl('Required stop could not be matched to a verified place candidate: {stop}', { stop })),
        ...routeVerification.warnings,
        ...daySchedules.warnings,
        ...openingHoursChecks.warnings,
        ...(daySchedules.status === 'complete' ? goldenHourWarnings(trip, days, suggestion, [...candidates.values()].map(candidate => candidate.place), daySchedules.days) : []),
      ];
      const draftId = storeSuggestionDraft({
        tripId,
        revisionNumber,
        suggestion,
        candidates: [...candidates.values()].map(candidate => candidate.place),
        existingStopIdsByPlaceId,
        routeVerification,
        daySchedules,
        openingHoursChecks,
        unresolvedRequiredStops,
        defaultVisitDurationMinutes,
        missingOvernightAccommodationDays,
        changedFrom,
        reordered,
        without: async placeId => {
          if (existingStopIdsByPlaceId.has(placeId)) return answer(suggestion, routeVerification, stays.filter(([id]) => id !== placeId), reordered);
          const smaller = { ...suggestion, days: suggestion.days.map(day => ({ ...day, placeIds: day.placeIds.filter(id => id !== placeId) })) };
          const routes = await verify(smaller);
          turnedDown.add(placeId);
          return answer(smaller, routes, stays, reordered);
        },
        arranged: async (days, reordered) => {
          const next = { ...suggestion, days };
          return answer(next, await verify(next), stays, reordered);
        },
        withStop: async (dayNumber, before, prompt) => {
          const drives = routeVerification.days.find(day => day.dayNumber === dayNumber)?.segments ?? [];
          const drive = drives.find(leg => leg.toPlaceId === before);
          if (!drive) throw new RequestError(tl('The route for that drive hasn’t been worked out, so no stop can be found along it.'), 422);
          const [{ place, minutes }] = await findAlong(suggestion.days.flatMap(day => day.placeIds).map(id => candidates.get(id)!.place), { ...drive, path: drive.geometry ? decodePolyline(drive.geometry) : [] }, prompt, 1);
          candidates.set(place.id, { placeId: place.id, place });
          const visit = earlierVisit(place);
          if (visit) visitedBefore[place.id] = visit;
          const next = { ...suggestion, days: suggestion.days.map(day => {
            if (day.dayNumber !== dayNumber) return day;
            const at = before === undefined ? day.placeIds.length : day.placeIds.indexOf(before);
            return { ...day, placeIds: [...day.placeIds.slice(0, at), place.id, ...day.placeIds.slice(at)] };
          }) };
          return answer(next, await verify(next), minutes ? [...stays, [place.id, minutes]] : stays, reordered);
        },
        ...(redoDay !== undefined ? { redoDay } : {}),
      });
      return {
        draftId,
        suggestion: { ...suggestion, warnings },
        candidates: [...candidates.values()].map(candidate => candidate.place),
        savedPlaceIds: [...existingStopIdsByPlaceId.keys()],
        changedFrom,
        visitedBefore,
        candidateSources,
        suggestionMetadata,
        routeVerification,
        daySchedules,
        openingHoursChecks,
        unresolvedRequiredStops,
        ...(redoDay !== undefined ? { redoDay } : {}),
      };
    };
    sendJson(res, 200, answer(fit.suggestion, fit.routes, aiStays, false));
    return true;
  } catch (error) {
    if (error instanceof RequestError) {
      finish(error.status, { error: error.message });
    } else {
      logProviderFailure('AI ideas, ' + asking, error);
      finish(503, { error: asking === 'places' ? tl('The places service isn’t answering right now. Try again in a minute.') : [aiTrouble(error) ?? tl('The AI service didn’t answer with a usable plan.'), tl('Try again in a few minutes.')].join(' ') });
    }
    return true;
  }
}
