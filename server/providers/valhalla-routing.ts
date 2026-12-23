import type { Coordinates, Location, RouteLeg } from '../trips/model.ts';
import { UnsupportedProviderCapabilityError, type ProviderResponse, type RouteOptions, type RoutingProvider } from './contracts.ts';
import { parseDurations, parseRoute, parseRoutes, parseSteps, tollMetres, tollPlaces, validateLocation } from './osrm-routing.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';
import { createProviderEndpointScope, ProviderResponseCache } from './response-cache.ts';

type Leg = Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>;
export interface ValhallaRoutingProviderOptions {
  alternativesResponseCache?: ProviderResponseCache<Leg[]>;
  /** Base URL of a Valhalla server, such as https://valhalla1.openstreetmap.de. */
  baseUrl: string;
  providerName?: string;
  request?: ProviderRequestOptions;
  now?: () => Date;
  cacheTtlMs?: number;
  cacheNow?: () => number;
}
/** Valhalla marks every tolled section, so steps without the mark mean no tolls (OSRM's public server marks none). */
const tolls = (legs: unknown): number | undefined => {
  const steps = Array.isArray(legs) ? (legs[0] as { steps?: unknown })?.steps : undefined;
  return Array.isArray(steps) ? tollMetres([{ steps: [...steps, { distance: 0, intersections: [{ classes: [] }] }] }]) : undefined;
};
/** The car settings that leave out unpaved roads and tolls. */
function carOptions(avoidTolls: boolean, sealed: boolean): Record<string, unknown> {
  return { ...(sealed ? { exclude_unpaved: true } : {}), ...(avoidTolls ? { exclude_tolls: true, use_tolls: 0 } : {}) };
}
interface Answer { code?: unknown; routes?: Array<{ legs?: unknown }>; warnings?: Array<{ code?: unknown }> }

/**
 * Valhalla, asked to answer in OSRM's format so routes read the same way. Unlike OSRM it can leave out unpaved
 * roads (exclude_unpaved). Tolls: a strict exclusion where the server allows it, otherwise a strong preference
 * that only counts as honoured when the route it returns has no tolled sections.
 */
export class ValhallaRoutingProvider implements RoutingProvider {
  private readonly baseUrl: URL;
  private readonly providerName: string;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly now: () => Date;
  private readonly cache: ProviderResponseCache<Leg>;
  private readonly alternativesCache: ProviderResponseCache<Leg[]>;
  constructor(options: ValhallaRoutingProviderOptions) {
    if (!options || typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) throw new TypeError('A Valhalla base URL is required.');
    this.baseUrl = new URL(options.baseUrl);
    if (this.baseUrl.protocol !== 'http:' && this.baseUrl.protocol !== 'https:') throw new TypeError('Valhalla base URLs must use HTTP or HTTPS.');
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/+$/, '') + '/';
    this.providerName = options.providerName?.trim() || 'valhalla';
    this.requestOptions = options.request ?? {};
    this.now = options.now ?? (() => new Date());
    this.cache = new ProviderResponseCache({ ttlMs: options.cacheTtlMs, now: options.cacheNow });
    this.alternativesCache = options.alternativesResponseCache ?? new ProviderResponseCache({ ttlMs: options.cacheTtlMs, now: options.cacheNow });
  }

  /** Sealed only must leave unpaved roads out; prefer sealed tries that first, then any road. */
  private async ask(from: Location, to: Location, options: RouteOptions, alternates: number): Promise<Answer> {
    validateLocation(from, 'Origin');
    validateLocation(to, 'Destination');
    return this.sealedFirst(options, sealed => this.request(from, to, options.avoidTolls, sealed, alternates));
  }

  private async sealedFirst<T>(options: RouteOptions, request: (sealed: boolean) => Promise<T>): Promise<T> {
    const sealed = options.roadSurface === 'sealed_only' || options.roadSurface === 'sealed_preferred';
    try { return await request(sealed); }
    catch (error) {
      if (options.roadSurface !== 'sealed_preferred' || error instanceof UnsupportedProviderCapabilityError) throw error;
      return request(false);
    }
  }

  async durations(points: Coordinates[], options: RouteOptions): Promise<ProviderResponse<number[][]>> {
    points.forEach(point => validateLocation(point, 'Point'));
    const locations = points.map(point => ({ lat: point.latitude, lon: point.longitude }));
    const data = await this.sealedFirst(options, async sealed => {
      const url = new URL('sources_to_targets', this.baseUrl);
      url.searchParams.set('json', JSON.stringify({ sources: locations, targets: locations, costing: 'auto', costing_options: { auto: carOptions(options.avoidTolls, sealed) } }));
      const response = await requestProvider(url, {}, this.requestOptions);
      if (!response.ok) throw new Error(`Valhalla matrix request failed (HTTP ${response.status}).`);
      let payload: { sources_to_targets?: unknown } | null;
      try { payload = await response.json() as { sources_to_targets?: unknown } | null; } catch { throw new Error('Valhalla returned invalid JSON.'); }
      const rows = payload?.sources_to_targets;
      return parseDurations(Array.isArray(rows) ? rows.map(row => Array.isArray(row) ? row.map(cell => cell?.time) : row) : rows, points.length);
    });
    return { data, metadata: { provider: this.providerName, retrievedAt: this.now().toISOString(), attribution: '© OpenStreetMap contributors' } };
  }

  private async request(from: Location, to: Location, avoidTolls: boolean, sealed: boolean, alternates: number): Promise<Answer> {
    const url = new URL('route', this.baseUrl);
    url.searchParams.set('json', JSON.stringify({
      locations: [{ lat: from.latitude, lon: from.longitude }, { lat: to.latitude, lon: to.longitude }],
      costing: 'auto', costing_options: { auto: carOptions(avoidTolls, sealed) }, format: 'osrm', shape_format: 'polyline5', ...(alternates ? { alternates } : {}),
    }));
    const response = await requestProvider(url, {}, this.requestOptions);
    if (!response.ok) throw new Error(`Valhalla routing request failed (HTTP ${response.status}).`);
    let payload: Answer;
    try { payload = await response.json() as Answer; } catch { throw new Error('Valhalla returned invalid JSON.'); }
    // 208: this server doesn't allow strict exclusions. The toll preference still counts if no tolled section is left.
    if (avoidTolls && Array.isArray(payload?.warnings) && payload.warnings.some(w => w?.code === 208)
      && (payload.routes ?? []).some(route => tolls(route?.legs) !== 0)) {
      throw new UnsupportedProviderCapabilityError('This Valhalla server cannot guarantee a route without toll roads.');
    }
    return payload;
  }

  route(from: Location, to: Location, options: RouteOptions): Promise<ProviderResponse<Leg>> {
    return this.cache.getOrLoad(this.providerName + ':' + createProviderEndpointScope(this.baseUrl), 'route', { from, to, options }, async () => {
      const payload = await this.ask(from, to, options, 0);
      const route = parseRoute(payload), legs = payload.routes?.[0]?.legs;
      const steps = parseSteps(legs), tollM = tolls(legs), calculatedAt = this.now().toISOString();
      return {
        data: { ...route, ...(steps.length ? { steps } : {}), ...(tollM !== undefined ? { tollMetres: tollM } : {}), provider: this.providerName, calculatedAt },
        metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
      };
    });
  }

  routeAlternatives(from: Location, to: Location, options: RouteOptions, maxAlternatives: number): Promise<ProviderResponse<Leg[]>> {
    if (!Number.isInteger(maxAlternatives) || maxAlternatives < 1 || maxAlternatives > 3) {
      throw new RangeError('Route alternatives must be a whole number between one and three.');
    }
    return this.alternativesCache.getOrLoad(this.providerName + ':' + createProviderEndpointScope(this.baseUrl), 'route-alternatives', { from, to, options, maxAlternatives }, async () => {
      const payload = await this.ask(from, to, options, maxAlternatives - 1);
      const routes = parseRoutes(payload).slice(0, maxAlternatives);
      const calculatedAt = this.now().toISOString();
      return {
        data: routes.map((route, i) => {
          const legs = payload.routes?.[i]?.legs, tollM = tolls(legs), tollAt = tollPlaces(legs);
          return { ...route, ...(tollM !== undefined ? { tollMetres: tollM } : {}), ...(tollAt.length ? { tollAt } : {}), provider: this.providerName, calculatedAt };
        }),
        metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
      };
    });
  }
}
