import type { Coordinates, Location, Place, RouteLeg, StopCategory, Trip, TripInterest, TripPreferences } from '../trips/model.ts';

/** A configured provider cannot honour an optional capability requested by the caller. */
export class UnsupportedProviderCapabilityError extends Error {
  constructor(message: string) { super(message); this.name = 'UnsupportedProviderCapabilityError'; }
}

/** Provenance attached to data returned by an external provider. */
export interface ProviderMetadata {
  provider: string;
  retrievedAt: string;
  /** Optional cache expiry supplied by the provider adapter, not an assertion of factual accuracy. */
  expiresAt?: string;
  /** When the underlying place or route information was last verified by its source. */
  verifiedAt?: string;
  attribution?: string;
}

export interface ProviderResponse<T> {
  data: T;
  metadata: ProviderMetadata;
}

export interface GeocodingSearch {
  query: string;
  near?: Coordinates;
  limit?: number;
}

/** openingHours: as OpenStreetMap writes them, when the address found is a place that has them. */
export type GeocodedLocation = Location & { openingHours?: string[] };
export interface GeocodingProvider {
  search(input: GeocodingSearch): Promise<ProviderResponse<GeocodedLocation[]>>;
  /** The town or locality at a position, or none. */
  reverse?(at: Coordinates): Promise<ProviderResponse<Location[]>>;
}

export interface PlacesSearch {
  query: string;
  near?: Coordinates;
  radiusMetres?: number;
  categories?: StopCategory[];
  interests?: TripInterest[];
  limit?: number;
  /** Also give towns with several places to eat, as lunch places with `eateries` set, on top of the limit. */
  foodTowns?: boolean;
}

export interface BoundingBox { south: number; west: number; north: number; east: number }
/** A road that isn't sealed (gravel, dirt, a track), as a line of [latitude, longitude] points. */
export interface UnsealedRoad { surface: string; name?: string; points: Array<[number, number]> }
export type RoadsideKind = 'fuel' | 'charging' | 'toilets' | 'food' | 'rest';
/** Somewhere to pull over: a fuel station with toilets has two kinds. */
export interface RoadsidePlace { kinds: RoadsideKind[]; name?: string; latitude: number; longitude: number }
/**
 * A road cars use, as [latitude, longitude] points. Limits are in km/h: `limit` for driving in the order of the points, `back`
 * for the other way. Left out when the map has none, so the road can still be told from one beside it that does.
 */
export interface SpeedRoad { id: number; points: Array<[number, number]>; oneway?: true; limit?: number; back?: number }
export interface PlacesProvider {
  search(input: PlacesSearch): Promise<ProviderResponse<Place[]>>;
  /** Optional: unsealed roads in an area (driving mode). */
  unsealedRoads?(area: BoundingBox): Promise<ProviderResponse<UnsealedRoad[]>>;
  /** Optional: unsealed roads within 1 km of each path of [latitude, longitude] points (a day's drives); null for a path that couldn't be checked while others could. */
  unsealedAlong?(paths: Array<Array<[number, number]>>): Promise<ProviderResponse<Array<UnsealedRoad[] | null>>>;
  /** Optional: fuel stations (or, with kind 'charging', charging stations) within 3 km of a path of [latitude, longitude] points, as [latitude, longitude]. */
  fuelStations?(path: Array<[number, number]>, kind?: 'fuel' | 'charging'): Promise<ProviderResponse<Array<[number, number]>>>;
  /** Optional: fuel, charging, toilets, food and rest areas within 2 km of a path (driving mode's What's ahead). */
  roadside?(path: Array<[number, number]>): Promise<ProviderResponse<RoadsidePlace[]>>;
  /** Optional: the roads within 150 m of a path with their speed limits (driving mode). */
  speedLimits?(path: Array<[number, number]>): Promise<ProviderResponse<SpeedRoad[]>>;
}

export interface RouteOptions {
  /** Providers must omit toll roads when this is true, or report that they cannot honour it. */
  avoidTolls: boolean;
  roadSurface: TripPreferences['roadSurface'];
}

export interface RoutingProvider {
  route(from: Location, to: Location, options: RouteOptions): Promise<ProviderResponse<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>>;
  /** Optional route-choice capability. Providers should return no more than maxAlternatives. */
  routeAlternatives?(
    from: Location,
    to: Location,
    options: RouteOptions,
    maxAlternatives: number,
  ): Promise<ProviderResponse<Array<Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>>>>;
  /** Optional: driving seconds from every point (row) to every point (column), in one request. */
  durations?(points: Coordinates[], options: RouteOptions): Promise<ProviderResponse<number[][]>>;
}

/**
 * A road route that breaks a preference beats a straight line, so this drops the rules the server can't promise,
 * the road surface first (OSRM can't follow it), then tolls (only some OSRM profiles can leave them out).
 */
export function routeAsNearAsPossible(routing: RoutingProvider, from: Location, to: Location, options: RouteOptions): ReturnType<RoutingProvider['route']> {
  return asNearAsPossible(options, attempt => routing.route(from, to, attempt));
}
export async function asNearAsPossible<T>(options: RouteOptions, ask: (options: RouteOptions) => Promise<T>): Promise<T> {
  const tries: RouteOptions[] = [options, { ...options, roadSurface: 'any' }, { avoidTolls: false, roadSurface: 'any' }]
    .filter((t, i, all) => all.findIndex(u => u.avoidTolls === t.avoidTolls && u.roadSurface === t.roadSurface) === i) as RouteOptions[];
  for (const attempt of tries.slice(0, -1)) {
    try { return await ask(attempt); }
    catch (error) { if (!(error instanceof UnsupportedProviderCapabilityError)) throw error; }
  }
  return ask(tries.at(-1)!);
}

/** One day's forecast at a place. Temperatures in °C, rain in mm, wind in km/h; any may be missing. */
export interface DayWeather {
  date: string;
  /** WMO weather interpretation code (0 clear … 99 thunderstorm with hail). */
  code: number;
  maxC?: number;
  minC?: number;
  /** Highest chance of rain in the day, 0–100. */
  rainChance?: number;
  rainMm?: number;
  windKmh?: number;
}
export interface WeatherProvider {
  /** data is null when the date is outside the forecast range. */
  forecast(at: Coordinates, date: string): Promise<ProviderResponse<DayWeather | null>>;
}

/** A freely licensed photo, with the credit its licence asks to be shown. */
export interface PlacePhoto {
  thumbUrl: string;
  /** The photo's own page, with its full licence and size. */
  pageUrl: string;
  title: string;
  author?: string;
  license: string;
}
export interface PhotosProvider {
  /** At most 3 photos of a named place, taken near it. */
  photos(name: string, at: Coordinates): Promise<ProviderResponse<PlacePhoto[]>>;
}

export interface AiStopCandidate {
  /** ID of a provider-sourced place or an existing saved stop; AI must not invent place identifiers. */
  placeId: string;
  place: Place;
  /** The traveller already went there on another trip, so somewhere new is preferred. */
  visitedBefore?: true;
  /** The AI named it from its own knowledge, and it was then found on the map. */
  yourIdea?: true;
  /** Where it was found, when the traveller named somewhere to go: around the start, around that place, or along one of two ways between them. */
  area?: 'start' | 'destination' | 'way 1' | 'way 2';
  /** Route estimate from the preceding itinerary location, when available. */
  routeFromPrevious?: Omit<RouteLeg, 'id' | 'fromStopId' | 'toStopId'>;
}

export interface AiItineraryRequest {
  trip: Pick<Trip, 'startDate' | 'endDate' | 'startLocation' | 'endLocation' | 'preferences'>;
  candidates: AiStopCandidate[];
  /** Existing stops that must remain in the itinerary. */
  requiredPlaceIds: string[];
  /** Existing saved stops that regeneration must keep on the same day, in the same order; new stops may go between them. */
  lockedStops: Array<{ placeId: string; dayNumber: number; order: number; /** How long the traveller means to stay now. */ minutes?: number }>;
  /** Candidates for the places the traveller asked to go to by name. They are in requiredPlaceIds too. */
  destinations?: string[];
  /** Where a round trip turns back to the start, and the day it stays the night there when it has several. */
  turnsBackAt?: { label: string; afterDay?: number };
  heading?: Heading;
  /** The one day being redone; the others stay as they are. */
  flexibleDay?: number;
  /** How many days the trip has, for trips without dates. */
  dayCount?: number;
  /** What the traveller asked for in their own words, e.g. "plan my lunch and dinner for each day". */
  request?: string;
}

export const DIRECTIONS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;
export type Direction = typeof DIRECTIONS[number];
/** The way the traveller asked to go from the start without naming a place, and about how far out in a straight line. */
export interface Heading { direction: Direction; aboutKm: number }

/** A whole trip described in one sentence, turned into what Trip needs to set it up. */
export interface TripBrief {
  name: string;
  /** The place to head for, as it would be typed into a search; empty for a trip with no single destination. */
  destination: string;
  days: number;
  /** True when the trip ends back where it started. */
  returnToStart: boolean;
  /** Where the trip starts, as it would be typed into a map search; empty to start from home. */
  start: string;
  /** The roads the user asked for: 'unsealed' for dirt, gravel or four-wheel driving, 'sealed' to stay on bitumen, else 'any'. */
  roads: 'any' | 'sealed' | 'unsealed';
  /** Every place the user asks to go to by name, the destination first; at most 3. */
  visit: string[];
  /** The kinds of stop asked for, such as photography; empty when not said. */
  kinds: StopCategory[];
  /** True when the user asks to come back a different way. */
  differentWayBack: boolean;
  /** True when the user asks to come back the same way; a round trip otherwise plans another one. */
  sameWayBack?: true;
  /** How long to stay at the destination, guessed from the reason for going; absent when the model gives none. */
  stayMinutes?: number;
  /** Where new stops are for: on the way to the place named, on the way back from it, both ways, or at that place; empty when not said. */
  where: '' | 'there' | 'back' | 'both' | 'at';
  /** When the user says they set off, as HH:mm; absent when not said. */
  startTime?: string;
  /** The way to go, when the user gives a direction and no place to go to. */
  heading?: Direction;
  /** With a heading, how long the user wants to drive: 'out' to the furthest point, for the whole 'trip' out and back, or each 'day'. */
  driving?: { minutes: number; per: 'out' | 'trip' | 'day' };
}

/** What the AI is told when asked for places it knows itself. */
export interface AiPlaceIdeasRequest {
  request?: string;
  start: Location;
  end: Location;
  /** Names of the places the trip goes to, and of the stops it has. */
  goingTo: string[];
  alreadyOnTrip: string[];
  /** Points the new stops should be near, with the town or locality there where it is known. */
  near: Array<{ latitude: number; longitude: number; place?: string }>;
  /** For one drive: only places on the way, and not in the towns it starts and ends in. */
  onTheWay?: true;
  heading?: Heading;
  /** There is no drive: only places this close to the point in near. */
  withinKm?: number;
  /** Earlier answers that couldn't be used, and why. */
  unsuitable?: Array<{ name: string; why: string }>;
  kinds: StopCategory[];
  interests: string[];
  exclusions: string[];
  days: number;
}
/** A place the AI knows. Its position is never taken from the AI: the name is looked up on the map. */
export interface AiPlaceIdea { name: string; town: string; category: StopCategory }

export interface AiSuggestedDay {
  dayNumber: number;
  /** Ordered references to candidate place IDs only. */
  placeIds: string[];
  /** How long to stay, in minutes by place ID, where the model has a view. */
  stayMinutes?: Record<string, number>;
  rationale?: string;
}

export interface AiItinerarySuggestion {
  days: AiSuggestedDay[];
  /** Human-readable trade-offs or constraints the model could not satisfy. */
  warnings: string[];
}

export interface ItinerarySuggestionProvider {
  suggest(input: AiItineraryRequest): Promise<ProviderResponse<AiItinerarySuggestion>>;
  brief?(prompt: string): Promise<TripBrief>;
  /** Real places the model knows, for the server to look up. With several services asked at once, onSome gets the new ones of each as it answers. */
  ideas?(input: AiPlaceIdeasRequest, onSome?: (ideas: AiPlaceIdea[]) => void): Promise<AiPlaceIdea[]>;
  /** How many services are asked for places at once. More of them have more to show. */
  readonly asksAtOnce?: number;
}

/** Minimal runtime check for provider envelopes before their metadata is persisted or exposed. */
export function isProviderResponse(value: unknown): value is ProviderResponse<unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const response = value as Record<string, unknown>;
  if (!('data' in response) || response.data === undefined) return false;
  if (response.metadata === null || typeof response.metadata !== 'object' || Array.isArray(response.metadata)) return false;
  const metadata = response.metadata as Record<string, unknown>;
  if (typeof metadata.provider !== 'string' || metadata.provider.trim().length === 0) return false;
  if (typeof metadata.retrievedAt !== 'string' || Number.isNaN(Date.parse(metadata.retrievedAt))) return false;
  for (const key of ['expiresAt', 'verifiedAt'] as const) {
    if (metadata[key] !== undefined && (typeof metadata[key] !== 'string' || Number.isNaN(Date.parse(metadata[key] as string)))) return false;
  }
  if (metadata.attribution !== undefined && typeof metadata.attribution !== 'string') return false;
  return true;
}
