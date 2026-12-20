import type { Location, RouteLeg } from '../trips/model.ts';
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
  routes?: Array<{ distance?: unknown; duration?: unknown; geometry?: unknown }>;
}
function validateLocation(location: Location, name: string): void {
  if (!location || typeof location !== 'object'
    || !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90
    || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
    throw new TypeError(`${name} must contain valid latitude and longitude coordinates.`);
  }
}
function parseRoutes(value: unknown): Array<{ distanceMetres: number; durationSeconds: number; geometry: string }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OSRM returned an invalid route response.');
  const response = value as OsrmRouteResponse;
  if (response.code !== 'Ok' || !Array.isArray(response.routes) || response.routes.length === 0) {
    throw new Error('OSRM did not return any usable route alternatives.');
  }
  return response.routes.map(route => parseRoute({ code: response.code, routes: [route] }));
}
function parseRoute(value: unknown): { distanceMetres: number; durationSeconds: number; geometry: string } {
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

/** OSRM cannot guarantee toll avoidance or road-surface constraints; those requests are rejected. */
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
    if (options.avoidTolls) throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee toll avoidance.');
    if (options.roadSurface !== 'any') throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee the requested road-surface preference.');
    return this.responseCache.getOrLoad(this.providerName + ':' + createProviderEndpointScope(this.baseUrl), 'route', { from, to, options }, async () => {
    const coordinates = [`${from.longitude},${from.latitude}`, `${to.longitude},${to.latitude}`].join(';');
    const url = new URL(`route/v1/driving/${coordinates}`, this.baseUrl);
    url.searchParams.set('overview', 'full');
    url.searchParams.set('geometries', 'polyline');
    url.searchParams.set('steps', 'false');
    const response = await requestProvider(url, {}, this.requestOptions);
    if (!response.ok) throw new Error(`OSRM routing request failed (HTTP ${response.status}).`);
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('OSRM returned invalid JSON.'); }
    const route = parseRoute(payload);
    const calculatedAt = this.now().toISOString();
    return {
      data: { ...route, provider: this.providerName, calculatedAt },
      metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
    };
    });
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
    if (options.avoidTolls) throw new UnsupportedProviderCapabilityError('The configured OSRM profile cannot guarantee toll avoidance.');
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
        url.searchParams.set('steps', 'false');
        url.searchParams.set('alternatives', String(maxAlternatives));
        const response = await requestProvider(url, {}, this.requestOptions);
        if (!response.ok) throw new Error(`OSRM routing request failed (HTTP ${response.status}).`);
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('OSRM returned invalid JSON.'); }
        const routes = parseRoutes(payload).slice(0, maxAlternatives);
        const calculatedAt = this.now().toISOString();
        return {
          data: routes.map(route => ({ ...route, provider: this.providerName, calculatedAt })),
          metadata: { provider: this.providerName, retrievedAt: calculatedAt, attribution: '© OpenStreetMap contributors' },
        };
      },
    );
  }
}
