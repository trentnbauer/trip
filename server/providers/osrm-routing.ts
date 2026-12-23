import type { Coordinates, Location, RouteLeg } from '../trips/model.ts';
import { UnsupportedProviderCapabilityError, type ProviderResponse, type RouteOptions, type RoutingProvider } from './contracts.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';
import { createProviderEndpointScope, ProviderResponseCache } from './response-cache.ts';

export interface OsrmRoutingProviderOptions {
  /** Base URL of an OSRM-compatible routing service. Prefer a self-hosted or contracted endpoint. */
  baseUrl: string;
  providerName?: string;
  request?: ProviderRequestOptions;
  now?: () => Date;
  responseCache?: ProviderResponseCache<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>;
  alternativesResponseCache?: ProviderResponseCache<Array<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>>;
  cacheTtlMs?: number;
  cacheNow?: () => number;
}
interface OsrmRouteResponse {
  code?: unknown;
  routes?: Array<{ distance?: unknown; duration?: unknown; geometry?: unknown; legs?: unknown }>;
}
/** One manoeuvre for turn-by-turn display: where it happens and the road you join. */
export interface RouteStep { type: string; modifier?: string; exit?: number; name: string; distanceMetres: number; at: [number, number] }
const word = (v: unknown) => typeof v === 'string' && /^[a-z ]{1,24}$/.test(v) ? v : undefined;
/** Metres of the route on toll roads: steps that pass an intersection OSRM tags with the toll class. Undefined without steps. */
export function tollMetres(legs: unknown): number | undefined {
  const raw = Array.isArray(legs) && legs[0] && typeof legs[0] === 'object' ? (legs[0] as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(raw)) return undefined;
  let metres = 0, classed = false;
  for (const step of raw) {
    classed ||= Array.isArray(step?.intersections) && step.intersections.some((i: { classes?: unknown }) => Array.isArray(i?.classes));
    const tolled = Array.isArray(step?.intersections) && step.intersections.some((i: { classes?: unknown }) => Array.isArray(i?.classes) && i.classes.includes('toll'));
    if (tolled && Number.isFinite(step.distance) && step.distance > 0) metres += step.distance;
  }
  // No classes anywhere means unknown, not toll-free: the public demo server sends none.
  return classed ? Math.round(metres) : undefined;
}
/** Where a route's toll roads are: the middle of each run of steps that pass a tolled intersection, as [latitude, longitude]. */
export function tollPlaces(legs: unknown): Array<[number, number]> {
  const raw = Array.isArray(legs) && legs[0] && typeof legs[0] === 'object' ? (legs[0] as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(raw)) return [];
  const places: Array<[number, number]> = [];
  let run: Array<[number, number]> = [];
  const close = () => { if (run.length) places.push(run[Math.floor(run.length / 2)]!); run = []; };
  for (const step of raw) {
    const tolled = (Array.isArray(step?.intersections) ? step.intersections : []).filter((i: { classes?: unknown }) => Array.isArray(i?.classes) && i.classes.includes('toll'));
    if (!tolled.length) close();
    for (const { location: at } of tolled) {
      if (Array.isArray(at) && Number.isFinite(at[0]) && Number.isFinite(at[1]) && Math.abs(at[1]) <= 90 && Math.abs(at[0]) <= 180) run.push([at[1], at[0]]);
    }
  }
  close();
  return places.slice(0, 50);
}
export function parseSteps(legs: unknown): RouteStep[] {
  const raw = Array.isArray(legs) && legs[0] && typeof legs[0] === 'object' ? (legs[0] as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(raw)) return [];
  const steps: RouteStep[] = [];
  for (const step of raw.slice(0, 500)) {
    const m = step?.maneuver, loc = m?.location;
    const type = word(m?.type);
    if (!type || !Array.isArray(loc) || !Number.isFinite(loc[0]) || !Number.isFinite(loc[1]) || Math.abs(loc[1]) > 90 || Math.abs(loc[0]) > 180) continue;
    steps.push({
      type, ...(word(m.modifier) ? { modifier: word(m.modifier) } : {}),
      ...(Number.isInteger(m.exit) && m.exit > 0 && m.exit < 20 ? { exit: m.exit } : {}),
      name: typeof step.name === 'string' ? step.name.slice(0, 120) : '',
      distanceMetres: Number.isFinite(step.distance) && step.distance >= 0 ? step.distance : 0,
      at: [loc[1], loc[0]],
    });
  }
  return steps;
}
export function validateLocation(location: Coordinates, name: string): void {
  if (!location || typeof location !== 'object'
    || !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90
    || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
    throw new TypeError(`${name} must contain valid latitude and longitude coordinates.`);
  }
}
export function parseRoutes(value: unknown): Array<{ distanceMetres: number; durationSeconds: number; geometry: string }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OSRM returned an invalid route response.');
  const response = value as OsrmRouteResponse;
  if (response.code !== 'Ok' || !Array.isArray(response.routes) || response.routes.length === 0) {
    throw new Error('OSRM did not return any usable route alternatives.');
  }
  return response.routes.map(route => parseRoute({ code: response.code, routes: [route] }));
}
export function parseRoute(value: unknown): { distanceMetres: number; durationSeconds: number; geometry: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OSRM returned an invalid route response.');
  const response = value as OsrmRouteResponse;
  const route = response.routes?.[0];
  if (response.code !== 'Ok' || !route
    || typeof route.distance !== 'number' || !Number.isFinite(route.distance) || route.distance < 0
    || typeof route.duration !== 'number' || !Number.isFinite(route.duration) || route.duration < 0
    || typeof route.geometry !== 'string' || route.geometry.length === 0) {
    throw new Error('OSRM did not return a usable route.');
  }
  return { distanceMetres: route.distance, durationSeconds: route.duration, geometry: route.geometry };
}

/** Seconds between every two points. A pair with no road between them comes as null, which leaves nothing to compare. */
export function parseDurations(rows: unknown, size: number): number[][] {
  if (!Array.isArray(rows) || rows.length !== size || rows.some(row => !Array.isArray(row) || row.length !== size
    || row.some(seconds => typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0))) {
    throw new Error('The routing server did not return a drive time for every pair of places.');
  }
  return rows as number[][];
}

/** A server whose profile can't exclude tolls answers 400 to exclude=toll (the bundled car profile can). */
function tollsUnsupported(response: Response, options: RouteOptions): void {
  if (options.avoidTolls && response.status === 400) throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot exclude toll roads.');
}

/** Tolls are left out with exclude=toll. OSRM cannot follow road-surface preferences; those requests are rejected. */
export class OsrmRoutingProvider implements RoutingProvider {
  private readonly baseUrl: URL;
  private readonly providerName: string;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly now: () => Date;
  private readonly responseCache: ProviderResponseCache<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>;
  private readonly alternativesResponseCache: ProviderResponseCache<Array<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>>;
  constructor(options: OsrmRoutingProviderOptions) {
    if (!options || typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) throw new TypeError('An OSRM base URL is required.');
    this.baseUrl = new URL(options.baseUrl);
    if (this.baseUrl.protocol !== 'http:' && this.baseUrl.protocol !== 'https:') throw new TypeError('OSRM base URLs must use HTTP or HTTPS.');
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/+$/, '') + '/';
    this.providerName = options.providerName?.trim() || 'osrm';
    this.requestOptions = options.request ?? {};
    this.now = options.now ?? (() => new Date());
    this.responseCache = options.responseCache ?? new ProviderResponseCache({ ttlMs: options.cacheTtlMs, now: options.cacheNow });
    this.alternativesResponseCache = options.alternativesResponseCache ?? new ProviderResponseCache({ ttlMs: options.cacheTtlMs, now: options.cacheNow });
  }
  async route(from: Location, to: Location, options: RouteOptions): Promise<ProviderResponse<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>> {
    validateLocation(from, 'Origin');
    validateLocation(to, 'Destination');
    if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee the requested road-surface preference.');
    return this.responseCache.getOrLoad(this.providerName + ':' + createProviderEndpointScope(this.baseUrl), 'route', { from, to, options }, async () => {
    const coordinates = [`${from.longitude},${from.latitude}`, `${to.longitude},${to.latitude}`].join(';');
    const url = new URL(`route/v1/driving/${coordinates}`, this.baseUrl);
    url.searchParams.set('overview', 'full');
    url.searchParams.set('geometries', 'polyline');
    url.searchParams.set('steps', 'true');
    if (options.avoidTolls) url.searchParams.set('exclude', 'toll');
    const response = await requestProvider(url, {}, this.requestOptions);
    tollsUnsupported(response, options);
    if (!response.ok) throw new Error(`OSRM routing request failed (HTTP ${response.status}).`);
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('OSRM returned invalid JSON.'); }
    const route = parseRoute(payload);
    const steps = parseSteps((payload as OsrmRouteResponse).routes?.[0]?.legs), tolls = tollMetres((payload as OsrmRouteResponse).routes?.[0]?.legs);
    const calculatedAt = this.now().toISOString();
    return {
      data: { ...route, ...(steps.length ? { steps } : {}), ...(tolls !== undefined ? { tollMetres: tolls } : {}), provider: this.providerName, calculatedAt },
      metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
    };
    });
  }

  async durations(points: Coordinates[], options: RouteOptions): Promise<ProviderResponse<number[][]>> {
    points.forEach(point => validateLocation(point, 'Point'));
    if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee the requested road-surface preference.');
    const url = new URL(`table/v1/driving/${points.map(point => `${point.longitude},${point.latitude}`).join(';')}`, this.baseUrl);
    url.searchParams.set('annotations', 'duration');
    if (options.avoidTolls) url.searchParams.set('exclude', 'toll');
    const response = await requestProvider(url, {}, this.requestOptions);
    tollsUnsupported(response, options);
    if (!response.ok) throw new Error(`OSRM table request failed (HTTP ${response.status}).`);
    let payload: { durations?: unknown } | null;
    try { payload = await response.json() as { durations?: unknown } | null; } catch { throw new Error('OSRM returned invalid JSON.'); }
    return {
      data: parseDurations(payload?.durations, points.length),
      metadata: { provider: this.providerName, retrievedAt: this.now().toISOString(), attribution: '© OpenStreetMap contributors' },
    };
  }

  async routeAlternatives(
    from: Location,
    to: Location,
    options: RouteOptions,
    maxAlternatives: number,
  ): Promise<ProviderResponse<Array<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>>> {
    validateLocation(from, 'Origin');
    validateLocation(to, 'Destination');
    if (!Number.isInteger(maxAlternatives) || maxAlternatives < 1 || maxAlternatives > 3) {
      throw new RangeError('Route alternatives must be a whole number between one and three.');
    }
    if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee the requested road-surface preference.');
    return this.alternativesResponseCache.getOrLoad(
      this.providerName + ':' + createProviderEndpointScope(this.baseUrl),
      'route-alternatives',
      { from, to, options, maxAlternatives },
      async () => {
        const coordinates = [`${from.longitude},${from.latitude}`, `${to.longitude},${to.latitude}`].join(';');
        const url = new URL(`route/v1/driving/${coordinates}`, this.baseUrl);
        url.searchParams.set('overview', 'full');
        url.searchParams.set('geometries', 'polyline');
        url.searchParams.set('steps', 'true');
        url.searchParams.set('alternatives', String(maxAlternatives));
        if (options.avoidTolls) url.searchParams.set('exclude', 'toll');
        const response = await requestProvider(url, {}, this.requestOptions);
        tollsUnsupported(response, options);
        if (!response.ok) throw new Error(`OSRM routing request failed (HTTP ${response.status}).`);
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('OSRM returned invalid JSON.'); }
        const legs = (payload as OsrmRouteResponse).routes?.map(route => route?.legs) ?? [];
        const routes = parseRoutes(payload).slice(0, maxAlternatives);
        const calculatedAt = this.now().toISOString();
        return {
          data: routes.map((route, i) => {
            const tolls = tollMetres(legs[i]), tollAt = tollPlaces(legs[i]);
            return { ...route, ...(tolls !== undefined ? { tollMetres: tolls } : {}), ...(tollAt.length ? { tollAt } : {}), provider: this.providerName, calculatedAt };
          }),
          metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
        };
      },
    );
  }
}
