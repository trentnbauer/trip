import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AiLogEntry } from './ai-log.ts';
import { failureReason, ProviderPausedError } from './request.ts';
import { tl } from '../../lib/i18n.ts';
import type { VictoriaAlerts } from './victoria-alerts.ts';
import { locatePlaces, readMapsLink, type MapsLink } from './google-maps-link.ts';
import type { Coordinates, Location, Place, RoadSurfacePreference, StopCategory, TripInterest } from '../trips/model.ts';
import { straightLineMetres, STRAIGHT_LINE, STRAIGHT_LINE_SPEED } from '../trips/route-refresh.ts';
import { asNearAsPossible, isProviderResponse, routeAsNearAsPossible, UnsupportedProviderCapabilityError, type GeocodingProvider, type ItinerarySuggestionProvider, type PhotosProvider, type PlacesProvider, type PlacesSearch, type ProviderResponse, type RouteOptions, type RoutingProvider, type WeatherProvider } from './contracts.ts';

export interface ProviderApiOptions {
  geocoding?: GeocodingProvider;
  places?: PlacesProvider;
  routing?: RoutingProvider;
  itinerary?: ItinerarySuggestionProvider;
  weather?: WeatherProvider;
  photos?: PhotosProvider;
  /** Fires, floods and closed roads; see trips/road-alerts-api.ts. */
  alerts?: VictoriaAlerts;
  /** Writes to the AI log, while it is on. */
  aiLog?: (entry: AiLogEntry) => Promise<void>;
}
const MAX_BODY_BYTES = 1024 * 1024;
const categories = new Set<StopCategory>(['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest']);
const interests = new Set<TripInterest>(['scenic', 'coastal', 'photography', 'food', 'history', 'nature', 'architecture', 'wildlife']);
const roadSurfaces = new Set<RoadSurfacePreference>(['any', 'sealed_preferred', 'sealed_only', 'unsealed_preferred']);

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
/** Says in the server's log why a service failed; the person only learns that it did. No request details: they hold places. */
export function logProviderFailure(what: string, error: unknown): void {
  if (error instanceof ProviderPausedError) return;
  console.warn(`Trip provider (${what}): ${failureReason(error)}`);
}
/** Places around a point, with the towns to eat in when there are meals to plan. */
export async function searchPlaces(places: PlacesProvider, search: PlacesSearch, foodTowns: boolean): Promise<ProviderResponse<Place[]>> {
  // Counting each town's places to eat is slower, so a server that can't do it still gives single restaurants.
  const response = foodTowns ? await places.search({ ...search, foodTowns: true }).catch(error => {
    logProviderFailure('towns to eat in', error);
    return places.search(search);
  }) : await places.search(search);
  if (!isProviderResponse(response) || !Array.isArray(response.data)) throw new Error('Places provider returned an invalid response envelope.');
  return response;
}
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(415, tl('Content-Type must be application/json'));
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) { tooLarge = true; continue; }
    if (!tooLarge) chunks.push(buffer);
  }
  if (tooLarge) throw new RequestError(413, tl('Request body is too large'));
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new RequestError(400, tl('Invalid JSON request body')); }
}
function parseCoordinates(value: unknown, field: string): Coordinates {
  if (!isRecord(value) || typeof value.latitude !== 'number' || !Number.isFinite(value.latitude)
    || value.latitude < -90 || value.latitude > 90 || typeof value.longitude !== 'number'
    || !Number.isFinite(value.longitude) || value.longitude < -180 || value.longitude > 180) {
    throw new RequestError(400, tl('Validation failed: {field}', { field }));
  }
  return { latitude: value.latitude, longitude: value.longitude };
}
function parseLocation(value: unknown, field: string): Location {
  const coordinates = parseCoordinates(value, field);
  if (!isRecord(value) || typeof value.label !== 'string' || !value.label.trim() || value.label.length > 300) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: field + '.label' }));
  }
  if (value.providerPlaceId !== undefined && (typeof value.providerPlaceId !== 'string' || value.providerPlaceId.length > 256)) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: field + '.providerPlaceId' }));
  }
  return {
    ...coordinates,
    label: value.label.trim(),
    ...(typeof value.providerPlaceId === 'string' ? { providerPlaceId: value.providerPlaceId } : {}),
  };
}
function parseLimit(value: unknown, fallback: number, max: number): number {
  const limit = value === undefined ? fallback : value;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'limit' }));
  }
  return limit;
}
function parseGeocodingInput(value: unknown) {
  if (!isRecord(value) || typeof value.query !== 'string' || !value.query.trim() || value.query.length > 200) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'query' }));
  }
  return {
    query: value.query.trim(),
    ...(value.near === undefined ? {} : { near: parseCoordinates(value.near, 'near') }),
    limit: parseLimit(value.limit, 5, 10),
  };
}
function parsePlacesInput(value: unknown) {
  if (!isRecord(value) || typeof value.query !== 'string' || value.query.length > 120) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'query' }));
  }
  const near = parseCoordinates(value.near, 'near');
  const radiusMetres = value.radiusMetres === undefined ? 5000 : value.radiusMetres;
  if (typeof radiusMetres !== 'number' || !Number.isInteger(radiusMetres) || radiusMetres < 100 || radiusMetres > 20_000) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'radiusMetres' }));
  }
  const parseEnumList = <T extends string>(items: unknown, allowed: Set<T>, field: string): T[] | undefined => {
    if (items === undefined) return undefined;
    if (!Array.isArray(items) || items.length > 30 || items.some(item => typeof item !== 'string' || !allowed.has(item as T))) {
      throw new RequestError(400, tl('Validation failed: {field}', { field }));
    }
    return [...new Set(items as T[])];
  };
  return {
    query: value.query.trim(),
    near,
    radiusMetres,
    categories: parseEnumList(value.categories, categories, 'categories'),
    interests: parseEnumList(value.interests, interests, 'interests'),
    limit: parseLimit(value.limit, 20, 50),
  };
}
/** Kept small (about 60 km across at most) so one request stays light on a shared Overpass server. */
function parseBoundingBox(value: unknown): { south: number; west: number; north: number; east: number } {
  const ok = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max;
  if (!isRecord(value) || !ok(value.south, 90) || !ok(value.north, 90) || !ok(value.west, 180) || !ok(value.east, 180)
    || value.north <= value.south || value.east <= value.west || value.north - value.south > 0.6 || value.east - value.west > 0.6) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'box' }));
  }
  return { south: value.south, west: value.west, north: value.north, east: value.east };
}
/** A day's drives: at most 600 points in all (one every 2 km), so one Overpass request stays reasonable. */
function parsePaths(value: Record<string, unknown>): Array<Array<[number, number]>> {
  if (!Array.isArray(value.paths) || !value.paths.length || value.paths.length > 100) throw new RequestError(400, tl('Validation failed: {field}', { field: 'paths' }));
  const paths = value.paths.map(path => parsePath({ path }));
  if (paths.reduce((n, path) => n + path.length, 0) > 600) throw new RequestError(400, tl('Validation failed: {field}', { field: 'paths' }));
  return paths;
}
/** At most 200 points (one every few kilometres of a day's drive), so one Overpass request stays reasonable. */
function parsePath(value: unknown): Array<[number, number]> {
  const path = isRecord(value) ? value.path : undefined;
  if (!Array.isArray(path) || path.length < 2 || path.length > 200 || !path.every(p => Array.isArray(p) && p.length === 2
    && typeof p[0] === 'number' && typeof p[1] === 'number' && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180)) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'path' }));
  }
  return path.map(p => [p[0], p[1]] as [number, number]);
}
function parseRouteOptions(value: Record<string, unknown>): RouteOptions {
  if (!isRecord(value.options) || typeof value.options.avoidTolls !== 'boolean'
    || typeof value.options.roadSurface !== 'string' || !roadSurfaces.has(value.options.roadSurface as RoadSurfacePreference)) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'options' }));
  }
  return { avoidTolls: value.options.avoidTolls, roadSurface: value.options.roadSurface as RoadSurfacePreference };
}
function parseRouteInput(value: unknown): { from: Location; to: Location; options: RouteOptions } {
  if (!isRecord(value)) throw new RequestError(400, tl('Validation failed: {field}', { field: 'options' }));
  const options = parseRouteOptions(value);
  return { from: parseLocation(value.from, 'from'), to: parseLocation(value.to, 'to'), options };
}
/** Drive times between every two of 2 to 50 points; straight lines at a rough speed when no routing server answers, as a day's legs do. */
async function driveTimes(body: unknown, routing?: RoutingProvider): Promise<ProviderResponse<number[][]>> {
  if (!isRecord(body) || !Array.isArray(body.points) || body.points.length < 2 || body.points.length > 50) {
    throw new RequestError(400, tl('Validation failed: {field}', { field: 'points' }));
  }
  const points = body.points.map(point => parseCoordinates(point, 'points')), options = parseRouteOptions(body);
  if (routing?.durations) {
    try { return await asNearAsPossible(options, attempt => routing.durations!(points, attempt)); }
    catch (error) { logProviderFailure('route-matrix', error); }
  }
  const at = points.map(point => ({ ...point, label: '' }));
  return {
    data: at.map(from => at.map(to => Math.round(straightLineMetres(from, to) / STRAIGHT_LINE_SPEED))),
    metadata: { provider: STRAIGHT_LINE, retrievedAt: new Date().toISOString() },
  };
}

/** The places a Google Maps share link points to, each with a name (empty for a bare pin) and a position. */
async function placesFromLink(body: unknown, geocoding?: GeocodingProvider) {
  if (!isRecord(body) || typeof body.link !== 'string' || !body.link.trim() || body.link.length > 8000) throw new RequestError(400, tl('Validation failed: {field}', { field: 'link' }));
  let link: MapsLink | undefined;
  try { link = await readMapsLink(body.link); }
  catch (error) {
    logProviderFailure('google-maps-link', error);
    throw new RequestError(503, tl('Google Maps isn’t answering right now. Try again in a minute.'));
  }
  if (!link) throw new RequestError(400, tl('That isn’t a Google Maps link. In Google Maps, choose Share, then Copy link.'));
  if (link.kind === 'list') throw new RequestError(422, tl('That link is a saved list, and Google doesn’t put a list’s places in its link. Share the places one at a time, or import the list as a file, as described below.'));
  if (link.kind === 'unknown') throw new RequestError(422, tl('That link doesn’t point to a place or directions. Share a place or a route from Google Maps instead.'));
  return locatePlaces(link.places, geocoding);
}

/** Handles POST /api/providers/{google-maps-link,geocode,places,route,route-alternatives,route-matrix,unsealed-roads,fuel-stations,roadside,speed-limits,weather,photos}. Providers are injected by the server configuration. */
export async function handleProviderApi(
  req: IncomingMessage,
  res: ServerResponse,
  providers: ProviderApiOptions = {},
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  const operation = pathname === '/api/providers/geocode' ? 'geocode'
    : pathname === '/api/providers/google-maps-link' ? 'google-maps-link'
    : pathname === '/api/providers/places' ? 'places'
      : pathname === '/api/providers/route' ? 'route'
        : pathname === '/api/providers/route-alternatives' ? 'route-alternatives'
          : pathname === '/api/providers/route-matrix' ? 'route-matrix'
          : pathname === '/api/providers/unsealed-roads' ? 'unsealed-roads'
          : pathname === '/api/providers/fuel-stations' ? 'fuel-stations'
          : pathname === '/api/providers/roadside' ? 'roadside'
          : pathname === '/api/providers/speed-limits' ? 'speed-limits'
            : pathname === '/api/providers/weather' ? 'weather'
              : pathname === '/api/providers/photos' ? 'photos' : undefined;
  if (!operation) return false;
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', allow: 'POST' });
    res.end(JSON.stringify({ error: tl('Method not allowed') }));
    return true;
  }
  const provider = operation === 'geocode' || operation === 'google-maps-link' ? providers.geocoding : operation === 'places' || operation === 'unsealed-roads' || operation === 'fuel-stations' || operation === 'roadside' || operation === 'speed-limits' ? providers.places : operation === 'weather' ? providers.weather : operation === 'photos' ? providers.photos : providers.routing;
  if (!provider && operation !== 'route-matrix' && operation !== 'google-maps-link') {
    const message = operation === 'geocode' ? tl('Geocoding provider is not configured on this server.')
      : operation === 'places' || operation === 'unsealed-roads' || operation === 'fuel-stations' || operation === 'roadside' || operation === 'speed-limits' ? tl('Places provider is not configured on this server.')
      : operation === 'weather' ? tl('Weather provider is not configured on this server.')
      : operation === 'photos' ? tl('Place photos are turned off on this server.')
      : tl('Routing provider is not configured on this server.');
    sendJson(res, 503, { error: message, notConfigured: true });
    return true;
  }
  try {
    const body = await readJsonBody(req);
    if (operation === 'google-maps-link') { sendJson(res, 200, await placesFromLink(body, providers.geocoding)); return true; }
    let result: ProviderResponse<unknown>;
    if (operation === 'geocode') result = await providers.geocoding!.search(parseGeocodingInput(body));
    else if (operation === 'places') result = await searchPlaces(providers.places!, parsePlacesInput(body), isRecord(body) && body.foodTowns === true);
    else if (operation === 'route-matrix') result = await driveTimes(body, providers.routing);
    else if (operation === 'weather') {
      const at = parseCoordinates(body, 'location');
      const date = isRecord(body) ? body.date : undefined;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z'))) {
        throw new RequestError(400, tl('Validation failed: {field}', { field: 'date' }));
      }
      result = await providers.weather!.forecast(at, date);
    }
    else if (operation === 'photos') {
      const at = parseLocation(body, 'location');
      result = await providers.photos!.photos(at.label, at);
    }
    else if (operation === 'unsealed-roads') {
      const paths = isRecord(body) && 'paths' in body ? parsePaths(body) : undefined, area = paths ? undefined : parseBoundingBox(body);
      if (paths ? !providers.places!.unsealedAlong : !providers.places!.unsealedRoads) throw new UnsupportedProviderCapabilityError('The configured places provider cannot list unsealed roads.');
      result = paths ? await providers.places!.unsealedAlong!(paths) : await providers.places!.unsealedRoads!(area!);
    }
    else if (operation === 'fuel-stations') {
      const path = parsePath(body);
      const kind = isRecord(body) ? body.kind ?? 'fuel' : 'fuel';
      if (kind !== 'fuel' && kind !== 'charging') throw new RequestError(400, tl('Validation failed: {field}', { field: 'kind' }));
      if (!providers.places!.fuelStations) throw new UnsupportedProviderCapabilityError('The configured places provider cannot list fuel stations.');
      result = await providers.places!.fuelStations(path, kind);
    }
    else if (operation === 'roadside') {
      const path = parsePath(body);
      if (!providers.places!.roadside) throw new UnsupportedProviderCapabilityError('The configured places provider cannot list places along a road.');
      result = await providers.places!.roadside(path);
    }
    else if (operation === 'speed-limits') {
      const path = parsePath(body);
      if (!providers.places!.speedLimits) throw new UnsupportedProviderCapabilityError('The configured places provider cannot list speed limits.');
      result = await providers.places!.speedLimits(path);
    }
    else if (operation === 'route') {
      const input = parseRouteInput(body);
      result = isRecord(body) && body.relax === true
        ? await routeAsNearAsPossible(providers.routing!, input.from, input.to, input.options)
        : await providers.routing!.route(input.from, input.to, input.options);
    } else {
      const input = parseRouteInput(body);
      const maxAlternatives = isRecord(body) && body.maxAlternatives !== undefined ? body.maxAlternatives : 3;
      if (typeof maxAlternatives !== 'number' || !Number.isInteger(maxAlternatives) || maxAlternatives < 1 || maxAlternatives > 3) {
        throw new RequestError(400, tl('Validation failed: {field}', { field: 'maxAlternatives' }));
      }
      if (!providers.routing!.routeAlternatives) throw new UnsupportedProviderCapabilityError('The configured routing provider does not support route alternatives.');
      result = await providers.routing!.routeAlternatives(input.from, input.to, input.options, maxAlternatives);
    }
    if (!isProviderResponse(result)) throw new Error('Provider returned an invalid response envelope.');
    sendJson(res, 200, result);
    return true;
  } catch (error) {
    if (error instanceof RequestError) sendJson(res, error.status, { error: error.message });
    else if (error instanceof UnsupportedProviderCapabilityError) sendJson(res, 422, { error: tl('Validation failed') });
    else {
      logProviderFailure(operation, error);
      // 503, not 502: Cloudflare swaps a 502's body for its own page, so the reason would never reach the app.
      sendJson(res, 503, { error: provider === providers.geocoding ? tl('The address search isn’t answering right now. Try again in a minute.')
        : provider === providers.places ? tl('The places service isn’t answering right now. Try again in a minute.')
        : provider === providers.weather ? tl('The weather service isn’t answering right now. Try again in a minute.')
        : provider === providers.photos ? tl('Wikimedia Commons isn’t answering right now. Try again in a minute.')
        : tl('The routing service isn’t answering right now. Try again in a minute.') });
    }
    return true;
  }
}
