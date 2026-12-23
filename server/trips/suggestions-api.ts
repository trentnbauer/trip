import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { Location, Place, Stop, StopCategory, Trip, TripDay, TripDayStop } from './model.ts';
import type { ApplyItineraryDayInput, AppUser, TripStore } from './store.ts';
import { isProviderResponse, type AiItineraryRequest, type AiPlaceIdea, type AiPlaceIdeasRequest, type AiItinerarySuggestion, type AiStopCandidate, type GeocodingProvider, type ItinerarySuggestionProvider, type PlacesProvider, type ProviderMetadata, type RoutingProvider, type TripBrief } from '../providers/contracts.ts';
import { logProviderFailure, searchPlaces } from '../providers/api.ts';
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
const MAX_PROMPT = 500;
type Point = { latitude: number; longitude: number };
/** One drive of the saved trip to find stops along: the one to this stop, or to the day's end. */
interface Between { dayNumber: number; beforeStopId?: string }
function parseBetween(value: unknown): Between {
  if (!isRecord(value) || Object.keys(value).some(key => key !== 'dayNumber' && key !== 'beforeStopId')
    || !Number.isInteger(value.dayNumber) || (value.beforeStopId !== undefined && typeof value.beforeStopId !== 'string')) throw new RequestError(tl('Validation failed'));
  return { dayNumber: value.dayNumber as number, ...(value.beforeStopId !== undefined ? { beforeStopId: value.beforeStopId as string } : {}) };
}
function cleanPrompt(value: unknown): string {
  if (value !== undefined && typeof value !== 'string') throw new RequestError(tl('Validation failed'));
  const prompt = (value ?? '').trim();
  if (prompt.length > MAX_PROMPT) throw new RequestError(tl('Keep the request under {max} characters.', { max: MAX_PROMPT }));
  return prompt;
}
const isPoint = (value: unknown): value is Point => isRecord(value) && Object.keys(value).every(key => key === 'latitude' || key === 'longitude')
  && typeof value.latitude === 'number' && Math.abs(value.latitude) <= 90 && typeof value.longitude === 'number' && Math.abs(value.longitude) <= 180;
/** The traveller's own words and up to 3 extra places to look for stops around (such as a day trip's destination),
 * from an optional JSON body {"prompt": "…", "near": [{latitude, longitude}]}, or one drive to find
 * stops along, as "between". The prompt is required for a trip brief. */
async function readPrompt(req: IncomingMessage, required: boolean): Promise<{ prompt: string; near: Point[]; between?: Between }> {
  if (!required && !req.headers['content-type']) return { prompt: '', near: [] };
  const body = await readApplyBody(req);
  if (Object.keys(body).some(key => key !== 'prompt' && (required || (key !== 'near' && key !== 'between')))
    || (body.near !== undefined && !(Array.isArray(body.near) && body.near.length <= 3 && body.near.every(isPoint)))) throw new RequestError(tl('Validation failed'));
  const prompt = cleanPrompt(body.prompt);
  if (required && !prompt) throw new RequestError(tl('Describe the trip you want.'));
  return { prompt, near: (body.near as Point[] | undefined) ?? [], ...(body.between !== undefined ? { between: parseBetween(body.between) } : {}) };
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
    let location: Location | undefined;
    try { location = (await providers.geocoding?.search({ query, limit: 1 }))?.data[0]; }
    catch (error) { logProviderFailure('AI ideas, finding a place', error); }
    if (!location) { warnings.push(tl('Couldn’t find {place} on the map, so there may be no stops there. Name a town or landmark near it.', { place: query })); continue; }
    const near = (other: Location) => straightLineMetres(other, location) < 1000;
    const saved = savedStops.find(stop => near(stop.location));
    if (saved) { alreadyOnTrip.push(saved); continue; }
    if ([...ends, ...destinations.map(place => place.location)].some(near)) continue;
    const id = 'geocoded:' + (location.providerPlaceId ?? location.latitude + ',' + location.longitude);
    destinations.push({ id, name: (location.label.split(',')[0].trim() || query).slice(0, 120), category: 'attraction', location, source: { provider: 'geocoding' } });
  }
  return { brief, destinations, alreadyOnTrip, warnings };
}
/** Places the AI knows itself, each found on the map near the drive. An extra: without them the plan uses the places service alone. */
async function aiPlaces(providers: ItinerarySuggestionProviders, input: AiPlaceIdeasRequest): Promise<{ places: Place[]; notFound: string[] }> {
  const { itinerary, geocoding } = providers;
  if (!itinerary?.ideas || !geocoding) return { places: [], notFound: [] };
  let ideas: AiPlaceIdea[];
  try { ideas = await itinerary.ideas(input); }
  catch (error) { logProviderFailure('AI ideas, places the AI knows', error); return { places: [], notFound: [] }; }
  const notFound: string[] = [];
  const places = await Promise.all(ideas.map(async ({ name, town, category }): Promise<Place[]> => {
    let location: Location | undefined;
    try { location = (await geocoding.search({ query: town ? name + ', ' + town : name, limit: 1 })).data[0]; }
    catch (error) { logProviderFailure('AI ideas, finding a place the AI knows', error); return []; }
    // Further away than this it is another place of the same name.
    if (!location || !input.near.some(point => straightLineMetres({ label: '', ...point }, location) < 100_000)) { notFound.push(name); return []; }
    const id = 'geocoded:' + (location.providerPlaceId ?? location.latitude + ',' + location.longitude);
    return [{ id, name, category, location, source: { provider: 'geocoding' } }];
  }));
  return { places: places.flat(), notFound };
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
      sendJson(res, 503, { error: tl('The AI service didn’t answer with a usable trip. Try saying where to go and for how many days.') });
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
  let asking: 'places' | 'AI' = 'places';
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
    const { prompt, near, between } = await readPrompt(req, false);
    // Taken now, so that a draft made while someone edits the trip can't be applied over the edit.
    const revisionNumber = store.listRevisions(tripId)[0]?.revisionNumber ?? 0;
    const days = store.listDays(tripId);
    if (between && redoDay !== undefined) throw new RequestError(tl('Validation failed'));
    if (redoDay !== undefined && !days.some(day => day.dayNumber === redoDay)) throw new RequestError('Invalid redoDay query parameter.');
    // Redoing a day: its AI stops that nobody edited or locked are left out, to be planned afresh.
    const replaced = (day: TripDay, { association, stop }: { association: TripDayStop; stop: Stop }) => day.dayNumber === redoDay && stop.origin === 'generated' && !association.locked;
    const savedStops = days.flatMap(day => store.listDayStops(day.id).filter(item => !replaced(day, item)).map(item => item.stop));
    const { brief, destinations, alreadyOnTrip, warnings: requestWarnings } = await readRequest(between ? '' : prompt, providers, [
      trip.startLocation, trip.endLocation, ...days.flatMap(day => [day.startLocation, day.endLocation]),
    ].filter(location => location !== undefined), savedStops);
    // "On the way back" is back from the place named, else from the stop furthest from the start.
    const farthest = [...savedStops].sort((a, b) => straightLineMetres(trip.startLocation, b.location) - straightLineMetres(trip.startLocation, a.location))[0];
    const loop = !trip.endLocation || straightLineMetres(trip.startLocation, trip.endLocation) < 1000;
    // A round trip of several days spends one night at the place it goes to (see addTripDays in web/app.js).
    const nights = loop && redoDay === undefined && !between ? days.slice(0, -1).filter(day => day.endLocation) : [];
    const night = nights.length === 1 && brief?.where !== 'there' && brief?.where !== 'back' ? nights[0] : undefined;
    // The first plan of a round trip comes back another way, unless the request says otherwise or is about something else.
    const byDefault = loop && redoDay === undefined && !between && savedStops.length <= (night ? 0 : 1) && !brief?.sameWayBack
      && (!brief?.where || brief.where === 'both') && (!brief?.kinds.length || brief.kinds.some(kind => SIGHTS.includes(kind)));
    const turnDay = byDefault || brief?.differentWayBack ? night : undefined;
    const onlyStop = byDefault && !turnDay ? savedStops[0] : undefined;
    const farAs = (location?: Location) => location ? straightLineMetres(trip.startLocation, location) : 0;
    // A place named for a stop on the way isn't where a round trip turns back.
    const turningStop = onlyStop && farAs(onlyStop.location) > farAs(destinations[0]?.location) ? onlyStop
      : destinations.length || turnDay ? undefined : alreadyOnTrip[0] ?? (brief?.where || brief?.differentWayBack ? farthest : undefined);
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
    if (turningPoint && (destinations.length || differentWayBack)) {
      ways.forEach((point, i) => addCenter(point, i ? 'way 2' : 'way 1'));
      if (byDefault) addCenter(turningPoint, 'destination');
    }
    else if (alreadyOnTrip.length && brief?.where === 'at') for (const stop of alreadyOnTrip) addCenter(stop.location);
    else {
      if (!side) addCenter(trip.startLocation);
      for (const point of alongTrip(store, trip, days, { redoDay, kept: item => savedStops.some(stop => stop.id === item.id), turn: turningStop?.id, side })) addCenter(point);
    }
    if (!side) for (const location of [...days.flatMap(day => [day.startLocation, day.endLocation]), trip.endLocation]) addCenter(location);
    for (const point of near) addCenter(point);
    // Stops along one drive have their own search, in findAlong.
    const searchCenters = between ? [] : [...centers.values()].slice(0, 6);
    const candidates = new Map<string, AiStopCandidate>();
    const candidateSources: ProviderMetadata[] = [];
    const perCenterLimit = Math.max(1, Math.ceil(candidateLimit / searchCenters.length));
    const exclusions = trip.preferences.exclusions;
    const visitsElsewhere = visitedElsewhere(store, tripId, user);
    const earlierVisit = (place: Place) => visitsElsewhere({ placeId: place.id, name: place.name, location: place.location });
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

    const ownPlaces = between ? { places: [], notFound: [] } : aiPlaces(providers, {
      ...(prompt ? { request: prompt } : {}),
      start: trip.startLocation, end: trip.endLocation ?? trip.startLocation,
      goingTo: [...new Set([...(differentWayBack ? [turningStop?.name ?? turningPoint!.label] : []), ...destinations.map(place => place.name), ...alreadyOnTrip.map(stop => stop.name)])], alreadyOnTrip: savedStops.map(stop => stop.name),
      near: searchCenters.map(({ latitude, longitude }) => ({ latitude, longitude })),
      kinds, interests: trip.preferences.interests, exclusions,
      days: Math.max(1, dayCount, days.length),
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
    // A plan can be made from part of the drive, and says so; with nothing found anywhere there is no plan.
    if (searchError && !found.some(Boolean)) throw searchError;
    if (searchError) requestWarnings.push(tl('The places service didn’t answer for part of the drive, so stops may be missing there. Try again in a few minutes.'));
    for (const place of destinations) candidates.set(place.id, { placeId: place.id, place, area: 'destination' });
    for (const item of found) {
      if (!item) continue;
      candidateSources.push(item.response.metadata);
      const eligible = item.response.data.filter(place => isValidPlace(place) && !excluded(place, exclusions) && !candidates.has(place.id))
        // Somewhere new first, so that places already visited are the ones left off a full list.
        .sort((a, b) => Number(!!earlierVisit(a)) - Number(!!earlierVisit(b)));
      // A few towns to eat in come on top, since they are what a meal is planned in first.
      const towns = eligible.filter(place => place.eateries).slice(0, 4);
      for (const place of [...towns, ...spreadKinds(eligible.filter(place => !place.eateries), perCenterLimit)]) candidates.set(place.id, { placeId: place.id, place, ...(item.area ? { area: item.area } : {}) });
    }

    const { places: known, notFound } = await ownPlaces;
    for (const place of known) {
      if (!isValidPlace(place) || excluded(place, exclusions) || (!addMeals && !isSight(place.category))) continue;
      const near = (other: Location) => straightLineMetres(other, place.location);
      const sameName = (name: string) => name.trim().toLocaleLowerCase() === place.name.toLocaleLowerCase();
      if (savedStops.some(stop => near(stop.location) < 100 || (sameName(stop.name) && near(stop.location) < 2000))) continue;
      // The places service's own record is kept when it has the place too, since it may have opening hours.
      const listed = candidates.get(place.id) ?? [...candidates.values()].find(item => !item.place.eateries && sameName(item.place.name) && near(item.place.location) < 2000);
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
          sendJson(res, 422, { error: tl('The saved itinerary contains duplicate place references that cannot be safely regenerated.') });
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
    for (const required of between ? [] : trip.preferences.requiredStops) {
      let candidate = requiredCandidate(candidates, required);
      if (!candidate) {
        for (const near of searchCenters) {
          if (requiredLookups >= 10) break;
          requiredLookups++;
          const response = await providers.places.search({ query: required, near, radiusMetres, limit: 10 });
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

    if (candidates.size === 0 && !between) {
      sendJson(res, 422, { error: tl('No eligible place candidates were found for this trip.'), warnings: [tl('No eligible place candidates were found for this trip.')] });
      return true;
    }
    if (candidates.size > 100 || lockedStops.length > 100) {
      sendJson(res, 422, { error: tl('The existing itinerary contains too many stops to generate safely in one request.'), warnings: [tl('The existing itinerary contains too many stops to generate safely in one request.')] });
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
    /** Finds stops along a drive, best first: the AI picks from what is on the road or a short way off it, and what was asked for comes first. */
    const findAlong = async (planned: Place[], drive: { from: Location; to: Location; geometry?: string; durationSeconds: number }, prompt: string, most: number): Promise<Array<{ place: Place; minutes?: number }>> => {
      const { brief, destinations, warnings } = await readRequest(prompt, providers, [], []);
      if (brief && warnings.length) throw new RequestError(warnings[0], 422);
      const kinds = brief?.kinds ?? [], wantsMeal = kinds.includes('lunch') || kinds.includes('dinner');
      const path: Point[] = destinations.length ? [destinations[0].location] : [drive.from, ...(drive.geometry ? decodePolyline(drive.geometry) : []), drive.to];
      const metres = (a: Point, b: Point) => straightLineMetres({ label: '', ...a }, { label: '', ...b });
      const same = (a: Place, b: Place) => a.id === b.id || metres(a.location, b.location) < 100 || (a.name === b.name && metres(a.location, b.location) < 2000);
      const length = metres(drive.from, drive.to);
      // How far off the road is still a small detour: less on a short drive.
      const detour = destinations.length ? 5_000 : Math.min(10_000, Math.max(2_000, length / 4));
      const suits = (place: Place) => isValidPlace(place) && !excluded(place, trip.preferences.exclusions) && !turnedDown.has(place.id) && (place.category !== 'accommodation' || kinds.includes('accommodation')) && (wantsMeal || (place.category !== 'lunch' && place.category !== 'dinner'))
        && !planned.some(other => same(other, place))
        // Along the drive, and not back in the town at either end of it.
        && (destinations.length ? true : Math.min(metres(drive.from, place.location), metres(drive.to, place.location)) > length / 10)
        && onPath(path, place.location).metres <= detour;
      let choices: Array<{ place: Place; minutes?: number }>;
      // A place named, and not just a town to look for something in.
      if (destinations.length && !kinds.length) choices = [{ place: destinations[0], minutes: brief?.stayMinutes }];
      else {
        const near = destinations.length ? path.map(({ latitude, longitude }) => ({ latitude, longitude })) : spreadAlong(path);
        const categories = [...new Set<StopCategory>(kinds.length ? [...kinds, ...(kinds.some(isSight) ? ['scenic_lookout', 'photography'] as const : [])] : ['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe'])];
        const preferences = { ...trip.preferences, requiredStops: [] };
        const [own, ...found] = await Promise.all([
          kinds.length && !kinds.some(isSight) ? { places: [] } : aiPlaces(providers, {
            ...(prompt ? { request: prompt } : {}), start: drive.from, end: drive.to, goingTo: [], alreadyOnTrip: [...planned.map(place => place.name), ...[...turnedDown].flatMap(id => candidates.get(id)?.place.name ?? [])],
            near, kinds, interests: preferences.interests, exclusions: preferences.exclusions, days: 1,
          }),
          ...near.map(point => searchPlaces(places, { query: '', near: point, radiusMetres: 20_000, interests: kinds.length ? [] : preferences.interests, categories, limit: 50 }, wantsMeal)
            .then(response => response.data, error => { logProviderFailure('AI ideas, places', error); return undefined; })),
        ]);
        if (!own.places.length && !found.some(Boolean)) throw new Error('No places search along the drive was answered.');
        const options = new Map<string, AiStopCandidate>();
        for (const place of spreadKinds(found.flatMap(item => item ?? []).filter(suits), 40)) options.set(place.id, { placeId: place.id, place });
        for (const place of own.places.filter(suits)) options.set(place.id, { placeId: place.id, place, yourIdea: true });
        const nothing = () => new RequestError(tl('Nothing that suits was found along this drive. Ask for another kind of stop, or name a place.'), 422);
        if (!options.size) throw nothing();
        const limit = trip.preferences.maxLegMinutes, minutes = Math.round(drive.durationSeconds / 60);
        const tooLong = limit !== undefined && drive.durationSeconds > limit * 60;
        // One stop can break this drive up, but only near its middle: the middle third at least, since a drive just under twice the limit leaves no room.
        if (tooLong && minutes <= limit * 2) {
          const most = Math.max(limit / minutes, 2 / 3);
          const share = ({ location }: Place) => { const before = metres(drive.from, location); return before / (before + metres(location, drive.to)); };
          const outside = [...options.values()].filter(({ place }) => share(place) > most || share(place) < 1 - most);
          if (outside.length < options.size) for (const { placeId } of outside) options.delete(placeId);
        }
        const seen = (placeId: string) => !!earlierVisit(options.get(placeId)!.place);
        const input: AiItineraryRequest = {
          trip: { startLocation: drive.from, endLocation: drive.to, preferences },
          candidates: [...options.values()].map(option => seen(option.placeId) ? { ...option, visitedBefore: true as const } : option).sort((a, b) => Number(!!a.visitedBefore) - Number(!!b.visitedBefore)),
          requiredPlaceIds: [], lockedStops: [], dayCount: 1,
          request: (most === 1 ? 'Choose exactly one stop for this one drive, the best one for me' : `Name the ${most} best stops for this one drive, best first. I will pick from them, so ignore the limits on meals and on how much fits in a day. Give fewer only when fewer suit`) + ', and no meals unless I ask for one.'
            + (tooLong ? ` This drive takes about ${minutes} minutes and I want to drive at most ${limit} minutes in one go, so choose stops that break it up evenly.` : '') + (prompt ? ' ' + prompt : ''),
        };
        const response = await itinerary.suggest(input);
        if (!isProviderResponse(response)) throw new Error('AI provider returned an invalid response envelope.');
        const validation = validateAiItinerarySuggestion(input, restoreKeptStops(input, response.data));
        if (!validation.ok) throw new Error('AI provider returned an invalid itinerary suggestion.');
        suggestionMetadata = response.metadata;
        const picks = validation.value.days.flatMap(day => day.placeIds.map(id => ({ place: options.get(id)!.place, minutes: day.stayMinutes?.[id] })));
        const asked = (place: Place) => Number(kinds.includes(place.category));
        choices = picks.sort((a, b) => asked(b.place) - asked(a.place)).filter(({ place }, i) => !picks.slice(0, i).some(other => same(other.place, place))).slice(0, most);
        if (!choices.length) throw nothing();
      }
      const already = choices.find(({ place }) => planned.some(other => other.id === place.id));
      if (already) throw new RequestError(tl('{place} is already in the plan.', { place: already.place.name }), 422);
      return choices.map(({ place, minutes }) => ({
        place: place.category === 'lunch' || place.category === 'dinner' ? asMeal(place, kinds.includes('dinner') && !kinds.includes('lunch') ? 'dinner' : 'lunch') : place, minutes,
      }));
    };
    if (between) {
      const day = days.find(item => item.dayNumber === between.dayNumber);
      const stops = day ? store.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).map(item => item.stop) : [];
      const beforeStop = stops.find(stop => stop.id === between.beforeStopId);
      const fromStop = between.beforeStopId === undefined ? stops.at(-1) : stops[stops.indexOf(beforeStop!) - 1];
      // The saved drive, so that a road picked under Other routes is the one looked along.
      const leg = day && (beforeStop || between.beforeStopId === undefined) && store.listRouteLegs(day.id).find(item => item.toStopId === between.beforeStopId && item.fromStopId === fromStop?.id);
      if (!leg) throw new RequestError(tl('That drive isn’t part of the trip any more. Reload the page and try again.'), 422);
      asking = 'AI';
      const found = await findAlong(savedStops.map(stop => savedStopCandidate(stop).place), { from: leg.fromLocation, to: leg.toLocation, geometry: leg.geometry, durationSeconds: leg.durationSeconds }, prompt, 5);
      const path = leg.geometry ? decodePolyline(leg.geometry) : [leg.fromLocation, leg.toLocation];
      // In the order the drive reaches them, which is the order they are added in.
      sendJson(res, 200, { stops: found.sort((a, b) => onPath(path, a.place.location).at - onPath(path, b.place.location).at).map(({ place, minutes }) => ({
        place,
        durationMinutes: MEAL_MINUTES[place.category] ?? minutes ?? (place.category === 'photography' ? photographyVisitDurationMinutes : defaultVisitDurationMinutes),
        ...(earlierVisit(place) ? { visitedBefore: earlierVisit(place) } : {}),
      })) });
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
      ...(differentWayBack ? { turnsBackAt: { label: turningStop?.name ?? turningPoint!.label, ...(turnDay ? { afterDay: turnDay.dayNumber } : {}) } } : {}),
      ...(prompt ? { request: prompt } : {}),
    };
    asking = 'AI';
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
    const fit = await fitDays({ ...validation.value, days: planned }, {
      trip, tripDays: days, candidates, requiredPlaceIds, lockedStops, redoDay, startTime: startOf, kinds,
      ...(differentWayBack && turningPlace ? { differentWayBackFrom: turningPlace } : {}),
      ...(turnDay ? { turnAfterDay: turnDay.dayNumber } : {}),
      ...(side ? { newStops: { place: turningPlace!, side } } : {}),
      // Nearer than this, the way there is hardly a drive.
      ...(turningPoint && turningPlace && brief?.where !== 'at' && straightLineMetres(trip.startLocation, turningPoint) > 40_000 ? { alongTheWayTo: { place: turningPlace, only: !!brief?.where } } : {}),
      addMeals,
      visitMinutes: place => plannedDurations.get(place.id) ?? (MEAL_MINUTES[place.category] ?? (place.category === 'photography' ? photographyVisitDurationMinutes : defaultVisitDurationMinutes)),
      routes: verify,
    });
    if (asIdeas) {
      const places = [...candidates.values()].map(candidate => candidate.place);
      const schedules = buildSuggestionSchedules(startOf, defaultVisitDurationMinutes, trip, fit.suggestion, places, fit.routes, plannedDurations, photographyVisitDurationMinutes);
      const hours = schedules.status === 'complete' ? assessSuggestionOpeningHours(trip, days, fit.suggestion, places, schedules.days).checks : [];
      const ideas: Record<string, unknown>[] = [];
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
            durationMinutes: time?.visitDurationMinutes ?? plannedDurations.get(id) ?? MEAL_MINUTES[place.category] ?? (place.category === 'photography' ? photographyVisitDurationMinutes : defaultVisitDurationMinutes),
            ...(time ? { arrivalTime: time.arrivalTime } : {}),
            ...(extra === undefined ? {} : { extraDrivingMinutes: extra }),
            ...(hours.some(check => check.placeId === id && check.status === 'closed') ? { closed: true } : {}),
            ...(visit ? { visitedBefore: visit } : {}),
          });
        }
        plan.push({ dayNumber: day.dayNumber, startTime: startOf(day.dayNumber), stops });
      }
      if (!ideas.length) throw new RequestError([tl('Nothing new that suits was found. Name a town, or ask for another kind of stop.'), ...requestWarnings].join(' '), 422);
      sendJson(res, 200, { ideas, days: plan, warnings: [
        ...requestWarnings,
        ...(notFound.length ? [tl('The AI also suggested these, but they couldn’t be found on the map near your trip: {places}.', { places: notFound.join(', ') })] : []),
        ...(fit.leftOut.length ? [tl('Left out so the day isn’t too long: {places}.', { places: fit.leftOut.join(', ') })] : []),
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
          const [{ place, minutes }] = await findAlong(suggestion.days.flatMap(day => day.placeIds).map(id => candidates.get(id)!.place), drive, prompt, 1);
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
      sendJson(res, error.status, { error: error.message });
    } else {
      logProviderFailure('AI ideas, ' + asking, error);
      sendJson(res, 503, { error: asking === 'places' ? tl('The places service isn’t answering right now. Try again in a minute.') : tl('The AI service didn’t answer with a usable plan. Try again in a minute.') });
    }
    return true;
  }
}
