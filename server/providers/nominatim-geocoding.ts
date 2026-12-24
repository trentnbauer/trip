import type { Coordinates } from '../trips/model.ts';
import { UnsupportedProviderCapabilityError, type GeocodedLocation, type GeocodingProvider, type GeocodingSearch, type ProviderResponse } from './contracts.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';
import { createProviderEndpointScope, ProviderResponseCache } from './response-cache.ts';

export interface NominatimGeocodingProviderOptions {
  /** Base URL of a Nominatim-compatible service. No public endpoint is selected automatically. */
  baseUrl: string;
  /** Identifies the application as required by the public Nominatim usage policy. */
  userAgent: string;
  request?: ProviderRequestOptions;
  now?: () => Date;
  /** Injectable delay for deterministic tests. */
  sleep?: (milliseconds: number) => Promise<void>;
  responseCache?: ProviderResponseCache<GeocodedLocation[]>;
  cacheTtlMs?: number;
  cacheNow?: () => number;
}
interface NominatimResult {
  lat?: unknown;
  lon?: unknown;
  display_name?: unknown;
  osm_type?: unknown;
  osm_id?: unknown;
  place_id?: unknown;
  extratags?: { opening_hours?: unknown } | null;
}
const defaultSleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

function parseResults(value: unknown): GeocodedLocation[] {
  if (!Array.isArray(value)) throw new Error('Nominatim returned an invalid search response.');
  return value.flatMap((item: NominatimResult) => {
    if (!item || typeof item !== 'object' || typeof item.display_name !== 'string' || !item.display_name.trim()) return [];
    const latitude = typeof item.lat === 'string' || typeof item.lat === 'number' ? Number(item.lat) : Number.NaN;
    const longitude = typeof item.lon === 'string' || typeof item.lon === 'number' ? Number(item.lon) : Number.NaN;
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return [];
    const providerPlaceId = typeof item.osm_type === 'string' && (typeof item.osm_id === 'string' || typeof item.osm_id === 'number')
      ? `${item.osm_type}:${item.osm_id}`
      : item.place_id !== undefined ? `place:${item.place_id}` : undefined;
    const hours = item.extratags?.opening_hours;
    return [{ label: item.display_name.trim().slice(0, 300), latitude, longitude, ...(providerPlaceId ? { providerPlaceId } : {}), ...(typeof hours === 'string' && hours.trim() ? { openingHours: [hours.slice(0, 300)] } : {}) }];
  });
}

/**
 * Nominatim geocoder with a serialized one-request-per-second limiter.
 * The limiter is process-local; multi-instance deployments need a shared proxy/limiter.
 */
export class NominatimGeocodingProvider implements GeocodingProvider {
  private readonly baseUrl: URL;
  private readonly userAgent: string;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly responseCache: ProviderResponseCache<GeocodedLocation[]>;
  private queue: Promise<void> = Promise.resolve();
  private lastRequestStartedAt = Number.NEGATIVE_INFINITY;

  constructor(options: NominatimGeocodingProviderOptions) {
    if (!options || typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) throw new TypeError('A Nominatim base URL is required.');
    if (typeof options.userAgent !== 'string' || !options.userAgent.trim()) throw new TypeError('A descriptive application User-Agent is required.');
    this.baseUrl = new URL(options.baseUrl);
    if (this.baseUrl.protocol !== 'http:' && this.baseUrl.protocol !== 'https:') throw new TypeError('Nominatim base URLs must use HTTP or HTTPS.');
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/+$/, '') + '/';
    this.userAgent = options.userAgent.trim();
    this.requestOptions = options.request ?? {};
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? this.requestOptions.sleep ?? defaultSleep;
    this.responseCache = options.responseCache ?? new ProviderResponseCache({ ttlMs: options.cacheTtlMs ?? 24 * 60 * 60 * 1000, now: options.cacheNow });
  }

  private async waitForRateLimit(): Promise<void> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      const delay = this.lastRequestStartedAt + 1000 - this.now();
      if (delay > 0) await this.sleep(delay);
      this.lastRequestStartedAt = this.now();
    } finally {
      release();
    }
  }

  async search(input: GeocodingSearch): Promise<ProviderResponse<GeocodedLocation[]>> {
    if (!input || typeof input.query !== 'string' || !input.query.trim()) throw new TypeError('A geocoding query is required.');
    if (input.query.length > 200) throw new RangeError('Geocoding queries must be 200 characters or fewer.');
    if (input.near) throw new UnsupportedProviderCapabilityError('Nominatim proximity bias is not implemented by this adapter.');
    const limit = input.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new RangeError('Nominatim result limits must be between 1 and 10.');

    // extratags brings the opening hours.
    return this.ask('search', input, { q: input.query.trim(), limit: String(limit), extratags: '1' });
  }

  async reverse(at: Coordinates): Promise<ProviderResponse<GeocodedLocation[]>> {
    // Zoom 13 is a village or suburb, rather than the nearest house or the whole shire.
    return this.ask('reverse', at, { lat: String(at.latitude), lon: String(at.longitude), zoom: '13' });
  }

  private ask(path: 'search' | 'reverse', key: GeocodingSearch | Coordinates, params: Record<string, string>): Promise<ProviderResponse<GeocodedLocation[]>> {
    return this.responseCache.getOrLoad('nominatim:' + createProviderEndpointScope(this.baseUrl), path, key, async () => {
      await this.waitForRateLimit();
      const url = new URL(path, this.baseUrl);
      for (const [name, value] of Object.entries({ ...params, format: 'jsonv2' })) url.searchParams.set(name, value);
      const response = await requestProvider(url, {
        headers: { 'user-agent': this.userAgent, accept: 'application/json' },
      }, this.requestOptions);
      if (!response.ok) throw new Error(`Nominatim geocoding request failed (HTTP ${response.status}).`);
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error('Nominatim returned invalid JSON.'); }
      return {
        // A reverse lookup answers with one place, or an error object where there is none, which has no position and is left out.
        data: parseResults(path === 'reverse' ? [payload] : payload),
        metadata: {
          provider: 'nominatim',
          retrievedAt: new Date(this.now()).toISOString(),
          attribution: 'Data © OpenStreetMap contributors, ODbL',
        },
      };
    });
  }
}
