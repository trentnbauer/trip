import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { Place, Stop, StopCategory, Trip } from './model.ts';
import type { ApplyItineraryDayInput, AppUser, TripStore } from './store.ts';
import { isProviderResponse, type AiItineraryRequest, type AiItinerarySuggestion, type AiStopCandidate, type ItinerarySuggestionProvider, type PlacesProvider, type ProviderMetadata, type RoutingProvider } from '../providers/contracts.ts';
import { logProviderFailure } from '../providers/api.ts';
import { validateAiItinerarySuggestion } from '../providers/ai-validation.ts';
import { verifySuggestionRoutes, type SuggestionRouteVerification } from './route-verification.ts';
import { buildSuggestionSchedules, type SuggestionSchedules } from './suggestion-schedule.ts';
import { goldenHourWarnings } from './golden-hour.ts';
import { assessSuggestionOpeningHours, type SuggestionOpeningHoursResult } from './opening-hours.ts';
import { visitedElsewhere, type EarlierVisit } from './visited.ts';

export interface ItinerarySuggestionProviders {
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
  return [...candidates.values()].find(candidate =>
    candidate.placeId.toLocaleLowerCase() === normalized || candidate.place.name.trim().toLocaleLowerCase() === normalized);
}


function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
const MAX_PROMPT = 500;
type Point = { latitude: number; longitude: number };
const isPoint = (value: unknown): value is Point => isRecord(value) && Object.keys(value).every(key => key === 'latitude' || key === 'longitude')
  && typeof value.latitude === 'number' && Math.abs(value.latitude) <= 90 && typeof value.longitude === 'number' && Math.abs(value.longitude) <= 180;
/** The traveller's own words and up to 3 extra places to look for stops around (such as a day trip's destination),
 * from an optional JSON body {"prompt": "…", "near": [{latitude, longitude}]}. The prompt is required for a trip brief. */
async function readPrompt(req: IncomingMessage, required: boolean): Promise<{ prompt: string; near: Point[] }> {
  if (!required && !req.headers['content-type']) return { prompt: '', near: [] };
  const body = await readApplyBody(req);
  if (Object.keys(body).some(key => key !== 'prompt' && (required || key !== 'near')) || (body.prompt !== undefined && typeof body.prompt !== 'string')
    || (body.near !== undefined && !(Array.isArray(body.near) && body.near.length <= 3 && body.near.every(isPoint)))) throw new RequestError(tl('Validation failed'));
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (prompt.length > MAX_PROMPT) throw new RequestError(tl('Keep the request under {max} characters.', { max: MAX_PROMPT }));
  if (required && !prompt) throw new RequestError(tl('Describe the trip you want.'));
  return { prompt, near: (body.near as Point[] | undefined) ?? [] };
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
      ...(existingDay?.date ? { date: existingDay.date } : {}),
      stops,
      routeLegs,
    };
  });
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
        ...(requiresScheduleConfirmation ? draft.daySchedules.warnings.slice(1) : []),
      ],
    });
    return;
  }
  try {
    const days = buildApplyDays(draft, store);
    const snapshot = store.applyItinerarySuggestion(tripId, draft.revisionNumber, days, { redoDay: draft.redoDay });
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
  const match = pathname.match(/^\/api\/trips\/([^/]+)\/suggest-itinerary$/);
  if (pathname === '/api/ai/trip-brief') { await handleTripBrief(req, res, providers); return true; }
  if (!match && !applyMatch) return false;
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
  try { tripId = decodeURIComponent((applyMatch ?? match)![1]); }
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
  if (!providers.places || !providers.itinerary) {
    sendJson(res, 503, { error: providers.itinerary ? tl('Places provider is not configured on this server.') : tl('AI ideas aren’t set up on this server. An admin can add an AI service in Admin settings.'), notConfigured: true });
    return true;
  }

  let asking: 'places' | 'AI' = 'places';
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const radiusMetres = parseIntegerParameter(url, 'radiusMetres', 20_000, 100, 20_000);
    const candidateLimit = parseIntegerParameter(url, 'candidateLimit', 50, 1, 50);
    const startTime = parseStartTime(url);
    const defaultVisitDurationMinutes = parseIntegerParameter(url, 'visitDurationMinutes', 45, 0, 1440);
    const photographyVisitDurationMinutes = parseIntegerParameter(url, 'photographyVisitDurationMinutes', 60, 0, 1440);
    const redoDay = url.searchParams.has('redoDay') ? parseIntegerParameter(url, 'redoDay', 1, 1, 366) : undefined;
    const { prompt, near } = await readPrompt(req, false);
    const days = store.listDays(tripId);
    if (redoDay !== undefined && !days.some(day => day.dayNumber === redoDay)) throw new RequestError('Invalid redoDay query parameter.');
    const centers = new Map<string, { latitude: number; longitude: number }>();
    const addCenter = (location: Trip['startLocation'] | undefined) => {
      if (!location) return;
      centers.set(location.latitude + ',' + location.longitude, { latitude: location.latitude, longitude: location.longitude });
    };
    addCenter(trip.startLocation);
    for (const day of days) {
      addCenter(day.startLocation);
      addCenter(day.endLocation);
    }
    addCenter(trip.endLocation);
    for (const point of near) centers.set(point.latitude + ',' + point.longitude, point);
    const searchCenters = [...centers.values()].slice(0, 5);
    const candidates = new Map<string, AiStopCandidate>();
    const candidateSources: ProviderMetadata[] = [];
    const perCenterLimit = Math.max(1, Math.ceil(candidateLimit / searchCenters.length));
    const exclusions = trip.preferences.exclusions;
    const isMultiDay = days.length > 1 || Boolean(trip.startDate && trip.endDate && trip.startDate !== trip.endDate);
    const searchCategories: StopCategory[] = trip.preferences.interests.length
      ? (isMultiDay ? ['accommodation', 'lunch', 'dinner'] : ['lunch', 'dinner'])
      : (isMultiDay
        ? ['accommodation', 'attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner']
        : ['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner']);

    for (const near of searchCenters) {
      const response = await providers.places.search({
        query: '',
        near,
        radiusMetres,
        interests: trip.preferences.interests,
        categories: [...searchCategories],
        limit: perCenterLimit,
      });
      if (!isProviderResponse(response) || !Array.isArray(response.data)) throw new Error('Places provider returned an invalid response envelope.');
      candidateSources.push(response.metadata);
      for (const place of response.data) {
        if (isValidPlace(place) && !excluded(place, exclusions)) addCandidate(candidates, place);
        if (candidates.size >= candidateLimit) break;
      }
      if (candidates.size >= candidateLimit) break;
    }

    const requiredPlaceIds: string[] = [];
    const savedStopDurations = new Map<string, number>();
    const existingStopIdsByPlaceId = new Map<string, string>();
    const lockedStops: AiItineraryRequest['lockedStops'] = [];
    for (const day of days) {
      for (const { association, stop } of store.listDayStops(day.id)) {
        // Redoing a day: its AI stops that nobody edited or locked are left out, to be planned afresh.
        if (day.dayNumber === redoDay && stop.origin === 'generated' && !association.locked) continue;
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
        lockedStops.push({ placeId: candidate.placeId, dayNumber: day.dayNumber, order: association.order });
      }
    }

    const unresolvedRequiredStops: string[] = [];
    let requiredLookups = 0;
    for (const required of trip.preferences.requiredStops) {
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

    if (candidates.size === 0) {
      sendJson(res, 422, { error: tl('No eligible place candidates were found for this trip.'), warnings: [tl('No eligible place candidates were found for this trip.')] });
      return true;
    }
    if (candidates.size > 100 || lockedStops.length > 100) {
      sendJson(res, 422, { error: tl('The existing itinerary contains too many stops to generate safely in one request.'), warnings: [tl('The existing itinerary contains too many stops to generate safely in one request.')] });
      return true;
    }

    // Places visited on another trip go last and are marked, so the AI picks them less often. Stops that must stay are not.
    const earlierVisit = visitedElsewhere(store, tripId, user);
    const visitedBefore: Record<string, EarlierVisit> = {};
    for (const { placeId, place } of candidates.values()) {
      const visit = earlierVisit({ placeId, name: place.name, location: place.location });
      if (visit) visitedBefore[placeId] = visit;
    }
    const lessLikely = (placeId: string) => placeId in visitedBefore && !requiredPlaceIds.includes(placeId);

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
      ...(!trip.startDate && days.length ? { dayCount: days.length } : {}),
      ...(prompt ? { request: prompt } : {}),
    };
    asking = 'AI';
    const response = await providers.itinerary.suggest(input);
    if (!isProviderResponse(response)) throw new Error('AI provider returned an invalid response envelope.');
    // Redoing a day: every other day stays exactly as saved, whatever the model returned for it.
    const suggested = redoDay === undefined || !isRecord(response.data) || !Array.isArray(response.data.days) ? response.data : {
      ...response.data,
      days: response.data.days.map((day: unknown) => !isRecord(day) || day.dayNumber === redoDay ? day : {
        ...day, placeIds: lockedStops.filter(stop => stop.dayNumber === day.dayNumber).sort((a, b) => a.order - b.order).map(stop => stop.placeId),
      }),
    };
    const validation = validateAiItinerarySuggestion(input, suggested);
    if (!validation.ok || validation.value.days.length === 0 || validation.value.days.every(day => day.placeIds.length === 0)) {
      throw new Error('AI provider returned an invalid or empty itinerary suggestion.');
    }
    if (redoDay !== undefined && !validation.value.days.some(day => day.dayNumber === redoDay)) throw new Error('AI provider left out the day being redone.');
    const routeVerification = await verifySuggestionRoutes(
      trip, days, validation.value, [...candidates.values()].map(candidate => candidate.place), providers.routing,
    );

    const daySchedules = buildSuggestionSchedules(
      startTime, defaultVisitDurationMinutes, trip, validation.value,
      [...candidates.values()].map(candidate => candidate.place), routeVerification, savedStopDurations,
      photographyVisitDurationMinutes,
    );
    const openingHoursChecks = daySchedules.status === 'complete'
      ? assessSuggestionOpeningHours(trip, days, validation.value, [...candidates.values()].map(candidate => candidate.place), daySchedules.days)
      : { status: 'unavailable' as const, checks: [], warnings: [] };
    const accommodationAvailable = [...candidates.values()].some(candidate => candidate.place.category === 'accommodation');
    const accommodationPlaceIds = new Set([...candidates.values()]
      .filter(candidate => candidate.place.category === 'accommodation')
      .map(candidate => candidate.placeId));
    const missingOvernightAccommodationDays = isMultiDay
      ? validation.value.days.slice(0, -1)
        .filter(day => (redoDay === undefined || day.dayNumber === redoDay) && !day.placeIds.some(placeId => accommodationPlaceIds.has(placeId)))
        .map(day => day.dayNumber)
      : [];
    const overnightAccommodationWarnings = missingOvernightAccommodationDays.map(dayNumber =>
      tl('No overnight accommodation is scheduled after day {dayNumber}. Add an accommodation stop before applying this itinerary.', { dayNumber }));
    const warnings = [
      ...(isMultiDay && !accommodationAvailable ? [tl('No accommodation candidates were found for this multi-day trip; add an overnight stop manually or adjust the search area.')] : []),
      ...overnightAccommodationWarnings,
      ...validation.value.warnings,
      ...unresolvedRequiredStops.map(stop => tl('Required stop could not be matched to a verified place candidate: {stop}', { stop })),
      ...routeVerification.warnings,
      ...daySchedules.warnings,
      ...openingHoursChecks.warnings,
      ...(daySchedules.status === 'complete' ? goldenHourWarnings(trip, days, validation.value, [...candidates.values()].map(candidate => candidate.place), daySchedules.days) : []),
    ];
    const draftId = storeSuggestionDraft({
      tripId,
      revisionNumber: store.listRevisions(tripId)[0]?.revisionNumber ?? 0,
      suggestion: validation.value,
      candidates: [...candidates.values()].map(candidate => candidate.place),
      existingStopIdsByPlaceId,
      routeVerification,
      daySchedules,
      openingHoursChecks,
      unresolvedRequiredStops,
      defaultVisitDurationMinutes,
      missingOvernightAccommodationDays,
      ...(redoDay !== undefined ? { redoDay } : {}),
    });
    sendJson(res, 200, {
      draftId,
      suggestion: { ...validation.value, warnings },
      candidates: [...candidates.values()].map(candidate => candidate.place),
      visitedBefore,
      candidateSources,
      suggestionMetadata: response.metadata,
      routeVerification,
      daySchedules,
      openingHoursChecks,
      unresolvedRequiredStops,
      ...(redoDay !== undefined ? { redoDay } : {}),
    });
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
