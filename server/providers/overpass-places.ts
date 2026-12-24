import type { Place, StopCategory } from '../trips/model.ts';
import type { BoundingBox, PlacesProvider, PlacesSearch, ProviderResponse, RoadsideKind, RoadsidePlace, SpeedRoad, UnsealedRoad } from './contracts.ts';
import { createProviderCacheKey, MemoryProviderCache } from './cache.ts';
import type { SavedChecks } from './saved-checks.ts';
import { failureReason, ProviderPausedError, replyExcerpt, requestProvider, type ProviderRequestOptions } from './request.ts';
import { createProviderEndpointScope, ProviderResponseCache, type ProviderResponseCacheOptions } from './response-cache.ts';

export interface OverpassPlacesProviderOptions {
  endpoint: string;
  userAgent: string;
  request?: ProviderRequestOptions;
  now?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  responseCache?: ProviderResponseCache<Place[]>;
  cacheTtlMs?: number;
  cacheNow?: () => number;
  /** Another server is asked when this one fails, so a busy one is passed over at once instead of waited for. */
  hasFallback?: boolean;
  /** Where answers about a route are kept, shared by every server listed. */
  saved?: SavedChecks;
}
interface Selector { key: string; value?: string }
interface Element {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown };
  tags?: Record<string, unknown>;
}
interface ResponseData { elements?: unknown; remark?: unknown }
// The public servers give each address about two slots, and one stays taken for a while after its query ends. An address
// that keeps asking after a 429 is blocked outright, so after a failure nothing is sent for 30 seconds, then for twice as long each time.
const FIRST_PAUSE_MS = 30_000;
const MAX_PAUSE_MS = 10 * 60_000;
/** Roads and fuel stations rarely change, and every opening of a trip asks about each of its days. */
export const ROUTE_CHECK_TTL_MS = 30 * 24 * 60 * 60_000;
/** A town with fewer places to eat than this is no choice at all. */
const MIN_EATERIES = 3;
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const categorySelectors: Record<StopCategory, Selector[]> = {
  attraction: [{ key: 'tourism', value: 'attraction' }, { key: 'historic' }],
  scenic_lookout: [{ key: 'tourism', value: 'viewpoint' }],
  beach: [{ key: 'natural', value: 'beach' }],
  photography: [
    { key: 'tourism', value: 'viewpoint' }, { key: 'historic' },
    { key: 'tourism', value: 'artwork' }, { key: 'tourism', value: 'museum' }, { key: 'tourism', value: 'gallery' },
    { key: 'natural', value: 'waterfall' }, { key: 'natural', value: 'peak' }, { key: 'natural', value: 'cliff' },
    { key: 'man_made', value: 'lighthouse' }, { key: 'man_made', value: 'water_tower' },
    { key: 'leisure', value: 'park' }, { key: 'amenity', value: 'arts_centre' },
  ],
  cafe: [{ key: 'amenity', value: 'cafe' }, { key: 'shop', value: 'bakery' }],
  lunch: ['restaurant', 'fast_food', 'cafe', 'pub'].map(value => ({ key: 'amenity', value })),
  dinner: ['restaurant', 'fast_food', 'pub'].map(value => ({ key: 'amenity', value })),
  accommodation: ['hotel', 'motel', 'guest_house', 'hostel', 'camp_site'].map(value => ({ key: 'tourism', value })),
  fuel: [{ key: 'amenity', value: 'fuel' }],
  rest: [{ key: 'highway', value: 'rest_area' }, { key: 'amenity', value: 'toilets' }],
};
const interestSelectors: Record<string, Selector[]> = {
  scenic: categorySelectors.scenic_lookout,
  coastal: categorySelectors.beach,
  photography: categorySelectors.photography,
  food: [...categorySelectors.cafe, ...categorySelectors.lunch],
  history: [{ key: 'historic' }],
  nature: [{ key: 'natural' }],
  // Not every named building: most are shops, offices and halls.
  architecture: [{ key: 'heritage' }, ...['castle', 'cathedral', 'church', 'chapel', 'temple', 'mosque', 'synagogue', 'monastery', 'palace'].map(value => ({ key: 'building', value }))],
  wildlife: [{ key: 'leisure', value: 'bird_hide' }, { key: 'natural' }],
};

/** Escapes text for a regex inside a quoted Overpass string, in one pass: a regex backslash is written twice there. */
function escapeRegex(value: string): string {
  return value.replace(/["\\.*+?^$()|[\]{}]/g, char => char === '"' ? '\\"' : char === '\\' ? '\\\\\\\\' : '\\\\' + char);
}

function buildQuery(input: PlacesSearch, limit: number): string {
  if (!input.near) throw new TypeError('An approximate location is required for an Overpass places search.');
  const { latitude, longitude } = input.near;
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new TypeError('The places search location must contain valid latitude and longitude coordinates.');
  }
  const radius = input.radiusMetres ?? 5000;
  if (!Number.isInteger(radius) || radius < 100 || radius > 20_000) {
    throw new RangeError('Overpass search radius must be between 100 and 20000 metres.');
  }

  const selectors = new Map<string, Selector>();
  for (const category of input.categories ?? []) {
    for (const selector of categorySelectors[category] ?? []) selectors.set(selector.key + '=' + (selector.value ?? '*'), selector);
  }
  for (const interest of input.interests ?? []) {
    for (const selector of interestSelectors[interest] ?? []) selectors.set(selector.key + '=' + (selector.value ?? '*'), selector);
  }
  if (!selectors.size) {
    for (const values of Object.values(categorySelectors)) {
      for (const selector of values) selectors.set(selector.key + '=' + (selector.value ?? '*'), selector);
    }
  }

  const nameFilter = input.query.trim()
    ? '["name"~"' + escapeRegex(input.query.trim()) + '",i]'
    : '["name"]';
  const around = '(around:' + radius + ',' + latitude + ',' + longitude + ')';
  const clause = (selector: Selector) => {
    const tag = selector.value === undefined
      ? '["' + selector.key + '"]'
      : '["' + selector.key + '"="' + selector.value + '"]';
    // An old building can be a car dealer today. A search by name may be for exactly that, so it is left alone.
    const business = !input.query.trim() && ['historic', 'heritage', 'building'].includes(selector.key) ? '[!"shop"][!"office"][!"craft"][!"industrial"]["building"!~"^(retail|commercial|industrial|office|warehouse)$"]' : '';
    return 'nwr' + around + tag + business + nameFilter + ';';
  };
  // Places to eat are listed apart, or a town's restaurants use up the limit before anything else is reached.
  const isFood = (selector: Selector) => ['restaurant', 'fast_food', 'cafe', 'pub', 'bakery'].includes(selector.value ?? '');
  const groups = [[...selectors.values()].filter(selector => !isFood(selector)), [...selectors.values()].filter(isFood)].filter(group => group.length);
  // Each town is followed by a count of what there is to eat within a short walk or drive of its centre.
  const towns = input.foodTowns
    ? 'nwr(around:' + (radius + 1500) + ',' + latitude + ',' + longitude + ')["amenity"~"^(restaurant|cafe|fast_food|pub)$"]["name"]->.food;'
      + 'node' + around + '["place"~"^(city|town|village)$"]["name"]->.towns;foreach.towns->.town(.town out;nwr.food(around.town:1500);out count;);'
    : '';
  return '[out:json][timeout:' + (towns ? 25 : 15) + '][maxsize:67108864];' + groups.map((group, i) =>
    '(' + group.map(clause).join('') + ');out center tags ' + (groups.length === 1 ? limit : i ? Math.floor(limit / 2) || 1 : Math.ceil(limit / 2)) + ';').join('') + towns;
}

function categoryFor(tags: Record<string, unknown>, requested: StopCategory[] = [], interests: string[] = []): StopCategory | undefined {
  if (tags.tourism === 'viewpoint') return 'scenic_lookout';
  if (tags.natural === 'beach') return 'beach';
  const photographyRequested = requested.includes('photography') || interests.includes('photography');
  if (photographyRequested && (
    tags.historic || tags.tourism === 'artwork' || tags.tourism === 'museum' || tags.tourism === 'gallery'
    || tags.natural === 'waterfall' || tags.natural === 'peak' || tags.natural === 'cliff'
    || tags.man_made === 'lighthouse' || tags.man_made === 'water_tower'
    || tags.leisure === 'park' || tags.amenity === 'arts_centre'
  )) return 'photography';
  if (tags.amenity === 'cafe' || tags.shop === 'bakery') return 'cafe';
  // An old pub found while looking for history is a sight, not a meal.
  const pub = tags.amenity === 'pub' && (!tags.historic || requested.includes('lunch') || requested.includes('dinner'));
  if (tags.amenity === 'restaurant' || tags.amenity === 'fast_food' || pub) {
    return requested.includes('dinner') && !requested.includes('lunch') ? 'dinner' : 'lunch';
  }
  if (tags.amenity === 'fuel') return 'fuel';
  if (tags.tourism && ['hotel', 'motel', 'guest_house', 'hostel', 'camp_site'].includes(String(tags.tourism))) return 'accommodation';
  if (tags.highway === 'rest_area' || tags.amenity === 'toilets') return 'rest';
  if (tags.historic || tags.tourism === 'attraction' || ['museum', 'gallery', 'theme_park', 'zoo'].includes(String(tags.tourism))
    || tags.heritage || tags.building || tags.leisure === 'bird_hide' || tags.natural) return 'attraction';
  return undefined;
}

/** Anyone can write these: only a web address is kept, with the https:// that is often left off. */
function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 1900) return undefined;
  const text = value.trim();
  try {
    const url = new URL(/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text) ? 'https://' + text : text);
    return /^https?:$/.test(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

function parsePlaces(response: ResponseData, limit: number, requested: StopCategory[] = [], interests: string[] = []): Place[] {
  const places: Place[] = [];
  for (const raw of response.elements as Element[]) {
    if (!raw || typeof raw !== 'object'
      || !['node', 'way', 'relation'].includes(String(raw.type))
      || (typeof raw.id !== 'string' && typeof raw.id !== 'number')) continue;
    const tags = raw.tags && typeof raw.tags === 'object' ? raw.tags : {};
    const name = typeof tags.name === 'string' ? tags.name.trim().slice(0, 120) : '';
    const category = categoryFor(tags, requested, interests);
    const rawLatitude = raw.lat ?? raw.center?.lat;
    const rawLongitude = raw.lon ?? raw.center?.lon;
    const latitude = typeof rawLatitude === 'string' || typeof rawLatitude === 'number' ? Number(rawLatitude) : Number.NaN;
    const longitude = typeof rawLongitude === 'string' || typeof rawLongitude === 'number' ? Number(rawLongitude) : Number.NaN;
    if (!name || !category || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) continue;

    const providerPlaceId = String(raw.type) + ':' + String(raw.id);
    const fullAddress = tags['addr:full'];
    const address = typeof fullAddress === 'string' && fullAddress.trim()
      ? fullAddress
      : [tags['addr:housenumber'], tags['addr:street'], tags['addr:suburb'], tags['addr:city'], tags['addr:postcode']]
        .filter((part): part is string => typeof part === 'string' && !!part.trim()).join(', ');
    const website = webAddress(tags.website);
    places.push({
      id: 'overpass:' + providerPlaceId,
      name,
      category,
      location: { label: name, latitude, longitude, providerPlaceId },
      ...(typeof tags.description === 'string' ? { description: tags.description.slice(0, 2000) } : {}),
      ...(address ? { address: address.slice(0, 500) } : {}),
      ...(website ? { website } : {}),
      ...(typeof tags.opening_hours === 'string' && tags.opening_hours.trim() ? { openingHours: [tags.opening_hours.slice(0, 300)] } : {}),
      source: { provider: 'overpass', providerPlaceId },
    });
    if (places.length >= limit) break;
  }
  return places;
}

/** Splits off the towns, which are the elements with a count after them, keeping those with a choice of places to eat, most first. */
function parseFoodTowns(response: ResponseData): { towns: Place[]; rest: ResponseData } {
  const elements = response.elements as Element[];
  const isCount = (element?: Element) => element?.type === 'count';
  const towns = elements.flatMap((raw, i): Place[] => {
    const eateries = isCount(elements[i + 1]) ? Number(elements[i + 1].tags?.total) : 0;
    const name = typeof raw?.tags?.name === 'string' ? raw.tags.name.trim().slice(0, 100) : '';
    const latitude = Number(raw?.lat ?? Number.NaN), longitude = Number(raw?.lon ?? Number.NaN);
    if (!(eateries >= MIN_EATERIES) || isCount(raw) || !name || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) return [];
    const providerPlaceId = 'node:' + raw.id;
    return [{ id: 'overpass:' + providerPlaceId, name, category: 'lunch', location: { label: name, latitude, longitude, providerPlaceId }, eateries, source: { provider: 'overpass', providerPlaceId } }];
  }).sort((a, b) => b.eateries! - a.eateries!);
  return { towns, rest: { elements: elements.filter((raw, i) => !isCount(raw) && !isCount(elements[i + 1])) } };
}

/** An OpenStreetMap maxspeed in km/h. Only a plain number, or one in mph: "none", "walk" or "AU:urban" is not a number to show. */
function speedLimit(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^(\d{1,3})( ?mph)?$/.exec(value.trim()) : null;
  const kmh = match ? Number(match[1]) * (match[2] ? 1.609344 : 1) : 0;
  return kmh > 0 && kmh <= 200 ? kmh : undefined;
}

/** The roads that may touch this path, by the box around each, so one drive isn't saved with the whole day's roads. */
function roadsNear(path: Array<[number, number]>, roads: UnsealedRoad[]): UnsealedRoad[] {
  const box = (points: Array<[number, number]>) => [0, 1].map(i => [Math.min(...points.map(p => p[i])), Math.max(...points.map(p => p[i]))]);
  const area = box(path);
  return roads.filter(road => box(road.points).every(([low, high], i) => low <= area[i][1] + 0.05 && high >= area[i][0] - 0.05));
}

/** Searches a bounded area for tagged OSM candidates. Results are not a complete POI catalogue. */
export class OverpassPlacesProvider implements PlacesProvider {
  private readonly endpoint: URL;
  private readonly userAgent: string;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly responseCache: ProviderResponseCache<Place[]>;
  private queue: Promise<void> = Promise.resolve();
  private lastRequestStartedAt = Number.NEGATIVE_INFINITY;
  private readonly roadsCache: ProviderResponseCache<UnsealedRoad[]>;
  private readonly stationsCache: ProviderResponseCache<Array<[number, number]>>;
  private readonly roadsideCache: ProviderResponseCache<RoadsidePlace[]>;
  private readonly speedCache: ProviderResponseCache<SpeedRoad[]>;
  private readonly saved: SavedChecks;
  private alongTurn: Promise<void> = Promise.resolve();
  private readonly hasFallback: boolean;
  private pauseMs = 0;
  private pausedUntil = 0;
  private running = false;
  private readonly waiting: Array<() => void> = [];

  constructor(options: OverpassPlacesProviderOptions) {
    if (!options || typeof options.endpoint !== 'string' || !options.endpoint.trim()) {
      throw new TypeError('An Overpass interpreter endpoint is required.');
    }
    if (typeof options.userAgent !== 'string' || !options.userAgent.trim()) {
      throw new TypeError('A descriptive application User-Agent is required.');
    }
    this.endpoint = new URL(options.endpoint);
    if (this.endpoint.protocol !== 'http:' && this.endpoint.protocol !== 'https:') {
      throw new TypeError('Overpass endpoints must use HTTP or HTTPS.');
    }
    this.userAgent = options.userAgent.trim();
    // Longer than the longest [timeout:…] asked for below, so the server answers (or says why not) first.
    this.requestOptions = { timeoutMs: 30_000, ...options.request };
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? this.requestOptions.sleep ?? defaultSleep;
    this.responseCache = options.responseCache ?? new ProviderResponseCache({ ttlMs: options.cacheTtlMs ?? 15 * 60 * 1000, now: options.cacheNow });
    this.saved = options.saved ?? new MemoryProviderCache<unknown>({ now: options.cacheNow });
    const routeCache = <T>() => new ProviderResponseCache<T>({ ttlMs: ROUTE_CHECK_TTL_MS, now: options.cacheNow, cache: this.saved as ProviderResponseCacheOptions<T>['cache'] });
    this.roadsCache = routeCache();
    this.stationsCache = routeCache();
    this.roadsideCache = routeCache();
    this.speedCache = routeCache();
    this.hasFallback = options.hasFallback ?? false;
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

  /** Sends one query and gives the JSON it answers with, holding back while the server is busy, broken or has blocked us. A first failure is tried once more after the pause. */
  private async send(query: string, what: string): Promise<unknown> {
    for (;;) {
      const wait = this.pausedUntil - this.now();
      if (wait > 0) {
        if (this.hasFallback || wait > FIRST_PAUSE_MS) throw new ProviderPausedError(this.endpoint.host + ' ' + what + ' request not sent: the server is left alone for another ' + Math.ceil(wait / 1000) + ' seconds.');
        await this.sleep(wait);
      }
      await this.waitForRateLimit();
      let failure: unknown;
      try {
        const response = await requestProvider(this.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': this.userAgent, accept: 'application/json' },
          body: new URLSearchParams({ data: query }).toString(),
        }, this.requestOptions);
        const reply = await response.text();
        if (response.ok) {
          let payload: unknown;
          // An Overpass server without its database answers every query with an error page and HTTP 200.
          try { payload = JSON.parse(reply); } catch { throw new Error('it returned invalid JSON (HTTP ' + response.status + ', ' + (response.headers.get('content-type') ?? 'no content type') + '): ' + replyExcerpt(reply)); }
          this.pauseMs = 0;
          return payload;
        }
        failure = new Error(this.endpoint.host + ' ' + what + ' request failed (HTTP ' + response.status + ').');
        // Any other refusal is about this query, not about how busy the server is.
        if (response.status !== 429 && response.status < 500) throw failure;
      } catch (error) {
        if (error === failure) throw error;
        failure = error;
      }
      this.pauseMs = Math.min(MAX_PAUSE_MS, this.pauseMs * 2 || FIRST_PAUSE_MS);
      this.pausedUntil = this.now() + this.pauseMs;
      console.warn(`Trip provider (${what}): ${this.endpoint.host} is left alone for ${this.pauseMs / 1000} seconds, because: ${failureReason(failure)}`);
      if (this.hasFallback || this.pauseMs > FIRST_PAUSE_MS) throw new ProviderPausedError(failureReason(failure));
    }
  }

  /** Runs one query at a time and gives its elements. A query the server gave up on is an error, never an empty answer. */
  private async run(query: string, what: string, first = false): Promise<ResponseData> {
    if (this.running) await new Promise<void>(resolve => { if (first) this.waiting.unshift(resolve); else this.waiting.push(resolve); });
    else this.running = true;
    try {
      const payload = await this.send(query, what);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(this.endpoint.host + ' returned an invalid response.');
      const data = payload as ResponseData;
      if (typeof data.remark === 'string' && data.remark.trim()) throw new Error(this.endpoint.host + ' could not complete the query: ' + data.remark.trim());
      if (!Array.isArray(data.elements)) throw new Error(this.endpoint.host + ' returned an invalid elements list.');
      return data;
    } catch (error) {
      // The next server's answer hides this one's failure from everyone else. A pause has been logged already.
      if (this.hasFallback && !(error instanceof ProviderPausedError)) console.warn(`Trip provider (${what}): ${failureReason(error)}`);
      throw error;
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.running = false;
    }
  }

  /** Unsealed roads in any of these areas: surfaces OpenStreetMap marks as unpaved, and tracks with no surface given. */
  private async roadsIn(areas: string[], max: number): Promise<UnsealedRoad[]> {
    const query = '[out:json][timeout:25];(' + areas.map(area => `way["highway"]["surface"~"^(unpaved|gravel|fine_gravel|dirt|earth|ground|compacted|sand|mud|grass|pebblestone)$"](${area});way["highway"="track"][!"surface"](${area});`).join('') + `);out tags geom ${max};`;
    const elements = (await this.run(query, 'unsealed roads')).elements as unknown[];
    const roads: UnsealedRoad[] = [];
    for (const element of elements.slice(0, max)) {
      const e = element as { tags?: Record<string, unknown>; geometry?: unknown };
      if (!Array.isArray(e.geometry)) continue;
      const points = e.geometry.filter((g): g is { lat: number; lon: number } => !!g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180).slice(0, 500).map(g => [g.lat, g.lon] as [number, number]);
      if (points.length < 2) continue;
      const surface = typeof e.tags?.surface === 'string' ? e.tags.surface.slice(0, 40) : 'track';
      const name = typeof e.tags?.name === 'string' ? e.tags.name.slice(0, 120) : undefined;
      roads.push({ surface, ...(name ? { name } : {}), points });
    }
    return roads;
  }

  /** Unsealed roads in a box, for driving mode. */
  async unsealedRoads(area: BoundingBox): Promise<ProviderResponse<UnsealedRoad[]>> {
    const box = `${area.south},${area.west},${area.north},${area.east}`;
    return this.roadsCache.getOrLoad('overpass', 'unsealed-roads', box, async () => ({ data: await this.roadsIn([box], 400), metadata: this.metadata() }));
  }

  /**
   * Unsealed roads within 1 km of each path. Each path's answer is saved on its own and only the others are asked for, in
   * one query, so changing one drive doesn't lose what is known about the rest of the day.
   */
  async unsealedAlong(paths: Array<Array<[number, number]>>): Promise<ProviderResponse<Array<UnsealedRoad[] | null>>> {
    const lines = paths.map(path => path.map(([lat, lon]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(','));
    const keys = lines.map(line => createProviderCacheKey('overpass', 'unsealed-along', line));
    const known = () => keys.map(key => (this.saved.get(key) as UnsealedRoad[] | undefined) ?? null);
    let roads = known();
    if (roads.includes(null)) {
      // One at a time, looking again first: the check before this one may have been about the same drive.
      const turn = this.alongTurn.then(async () => {
        roads = known();
        const missing = lines.filter((_, i) => !roads[i]);
        if (!missing.length) return;
        const found = await this.roadsIn(missing.map(line => 'around:1000,' + line), 1500);
        roads = roads.map((saved, i) => {
          if (saved) return saved;
          const near = roadsNear(paths[i], found);
          this.saved.set(keys[i], near, ROUTE_CHECK_TTL_MS);
          return near;
        });
      });
      this.alongTurn = turn.catch(() => undefined);
      try { await turn; } catch (error) {
        if (this.hasFallback || roads.every(road => !road)) throw error;
        if (!(error instanceof ProviderPausedError)) console.warn(`Trip provider (unsealed roads): ${failureReason(error)}`);
      }
    }
    return { data: roads, metadata: this.metadata() };
  }

  private metadata() { return { provider: 'overpass', retrievedAt: new Date(this.now()).toISOString(), attribution: '© OpenStreetMap contributors' }; }

  /** Fuel stations (OpenStreetMap amenity=fuel) within 3 km of a path, for spotting long stretches with none. */
  async fuelStations(path: Array<[number, number]>, kind: 'fuel' | 'charging' = 'fuel'): Promise<ProviderResponse<Array<[number, number]>>> {
    const around = '(around:3000,' + path.map(([lat, lon]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(',') + ')';
    const query = '[out:json][timeout:25];nwr["amenity"="' + (kind === 'charging' ? 'charging_station' : 'fuel') + '"]' + around + ';out center 2000;';
    return this.stationsCache.getOrLoad('overpass', 'fuel-stations', query, async () => {
    const elements = (await this.run(query, 'fuel stations')).elements as Element[];
    const stations: Array<[number, number]> = [];
    for (const e of elements.slice(0, 2000)) {
      const lat = e?.lat ?? e?.center?.lat, lon = e?.lon ?? e?.center?.lon;
      if (typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) stations.push([lat, lon]);
    }
    return { data: stations, metadata: this.metadata() };
    });
  }

  /** Everything What's ahead shows, in one query, so a stretch of road is asked about once and not once for each kind. */
  async roadside(path: Array<[number, number]>): Promise<ProviderResponse<RoadsidePlace[]>> {
    const around = '(around:2000,' + path.map(([lat, lon]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(',') + ')', open = '["access"!~"^(private|no)$"]' + around;
    // shortcut: at most 1000 places to eat, listed apart so a city's can't crowd out the rest; split the path if the next one is ever missed.
    const query = '[out:json][timeout:25];(nwr["amenity"~"^(fuel|charging_station|toilets)$"]' + open + ';nwr["highway"~"^(rest_area|services)$"]' + open + ';);out center tags 1000;'
      + 'nwr["amenity"~"^(restaurant|cafe|fast_food|pub)$"]' + open + ';out center tags 1000;';
    return this.roadsideCache.getOrLoad('overpass', 'roadside', query, async () => {
      // Someone is waiting for this answer too.
      const elements = (await this.run(query, 'places ahead', true)).elements as Element[];
      const places: RoadsidePlace[] = [];
      for (const e of elements.slice(0, 2000)) {
        const latitude = e?.lat ?? e?.center?.lat, longitude = e?.lon ?? e?.center?.lon, tags = e?.tags ?? {};
        if (typeof latitude !== 'number' || typeof longitude !== 'number' || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) continue;
        const kinds: RoadsideKind[] = [];
        if (tags.amenity === 'fuel') kinds.push('fuel');
        if (tags.amenity === 'charging_station') kinds.push('charging');
        if (tags.amenity === 'toilets' || tags.toilets === 'yes') kinds.push('toilets');
        if (['restaurant', 'cafe', 'fast_food', 'pub'].includes(String(tags.amenity))) kinds.push('food');
        if (tags.highway === 'rest_area' || tags.highway === 'services') kinds.push('rest');
        const name = [tags.name, tags.brand].find((text): text is string => typeof text === 'string' && !!text.trim())?.trim().slice(0, 80);
        if (kinds.length) places.push({ kinds, ...(name ? { name } : {}), latitude, longitude });
      }
      return { data: places, metadata: this.metadata() };
    });
  }

  /** Every road for cars beside a path, the ones with no limit on the map too: without them the limit of the next road over would be taken for theirs. */
  async speedLimits(path: Array<[number, number]>): Promise<ProviderResponse<SpeedRoad[]>> {
    // shortcut: at most 4000 roads for one stretch; ask for shorter stretches if a city ever has more.
    const query = '[out:json][timeout:25];way["highway"~"^((motorway|trunk|primary|secondary|tertiary)(_link)?|unclassified|residential|living_street|road)$"](around:150,'
      + path.map(([lat, lon]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(',') + ');out tags geom 4000;';
    return this.speedCache.getOrLoad('overpass', 'speed-limits', query, async () => {
      const elements = (await this.run(query, 'speed limits')).elements as unknown[];
      const roads: SpeedRoad[] = [];
      for (const element of elements.slice(0, 4000)) {
        const e = element as { id?: unknown; tags?: Record<string, unknown>; geometry?: unknown } | null, tags = e?.tags ?? {};
        if (typeof e?.id !== 'number' || !Array.isArray(e.geometry)) continue;
        const points = e.geometry.filter((g): g is { lat: number; lon: number } => !!g && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180).map(g => [g.lat, g.lon] as [number, number]);
        if (points.length < 2) continue;
        const reversed = tags.oneway === '-1';
        const oneway = reversed || ['yes', 'true', '1'].includes(String(tags.oneway)) || (tags.oneway === undefined && (tags.highway === 'motorway' || tags.junction === 'roundabout'));
        const forward = speedLimit(tags['maxspeed:forward'] ?? tags.maxspeed), backward = speedLimit(tags['maxspeed:backward'] ?? tags.maxspeed);
        const [limit, back] = reversed ? [backward, forward] : [forward, backward];
        roads.push({ id: e.id, points: reversed ? points.reverse() : points, ...(oneway ? { oneway } : {}), ...(limit ? { limit } : {}), ...(back && !oneway ? { back } : {}) });
      }
      return { data: roads, metadata: this.metadata() };
    });
  }

  async search(input: PlacesSearch): Promise<ProviderResponse<Place[]>> {
    if (!input || typeof input.query !== 'string') throw new TypeError('A places search query is required.');
    if (input.query.length > 120) throw new RangeError('Places search queries must be 120 characters or fewer.');
    const limit = input.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new RangeError('Overpass result limits must be between 1 and 50.');
    }
    const query = buildQuery(input, limit);
    return this.responseCache.getOrLoad('overpass:' + createProviderEndpointScope(this.endpoint), 'search', input, async () => {
    // Someone is waiting for this answer, so it goes ahead of the checks on each day's route.
    const payload = await this.run(query, 'places', true);
    const retrievedAt = new Date(this.now()).toISOString();
    const { towns, rest } = input.foodTowns ? parseFoodTowns(payload) : { towns: [], rest: payload };
    return {
      data: [...towns, ...parsePlaces(rest, limit, input.categories, input.interests)],
      metadata: {
        provider: 'overpass',
        retrievedAt,
        attribution: '© OpenStreetMap contributors, ODbL',
      },
    };
    });
  }
}
