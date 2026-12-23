import { tl } from '../../lib/i18n.ts';
import type { Location, Place, Trip, TripDay } from './model.ts';
import { isProviderResponse, UnsupportedProviderCapabilityError, type AiItinerarySuggestion, type ProviderMetadata, type RoutingProvider } from '../providers/contracts.ts';

export interface RouteSegmentEstimate {
  from: Location;
  to: Location;
  fromPlaceId?: string;
  toPlaceId?: string;
  distanceMetres: number;
  durationSeconds: number;
  provider: string;
  calculatedAt: string;
  geometry?: string;
  metadata: ProviderMetadata;
}
export interface DayRouteEstimate {
  dayNumber: number;
  segments: RouteSegmentEstimate[];
  totalDistanceMetres: number;
  totalDrivingSeconds: number;
  withinDailyMax: boolean | null;
}
export interface SuggestionRouteVerification {
  status: 'not_configured' | 'complete' | 'partial' | 'unsupported';
  days: DayRouteEstimate[];
  totalDistanceMetres: number;
  totalDrivingSeconds: number;
  withinDailyMax: boolean | null;
  warnings: string[];
}
function sameLocation(a: Location, b: Location): boolean {
  return Math.abs(a.latitude - b.latitude) < 0.000001 && Math.abs(a.longitude - b.longitude) < 0.000001;
}

/** One drive between two places, with the trip's road preferences. Undefined when they are the same place. */
export async function estimateSegment(
  trip: Trip,
  provider: RoutingProvider,
  from: Location,
  to: Location,
  fromPlaceId?: string,
  toPlaceId?: string,
): Promise<RouteSegmentEstimate | undefined> {
  if (sameLocation(from, to)) return undefined;
  // What the router can't honour is dropped, as route legs do: a road-surface preference (never "sealed only"), then
  // avoiding tolls, which public OSRM servers refuse.
  const surface = trip.preferences.roadSurface;
  const tries = surface === 'sealed_only'
    ? [{ avoidTolls: true, roadSurface: surface }, { avoidTolls: false, roadSurface: surface }]
    : [{ avoidTolls: true, roadSurface: surface }, { avoidTolls: true, roadSurface: 'any' as const }, { avoidTolls: false, roadSurface: 'any' as const }];
  let response: Awaited<ReturnType<RoutingProvider['route']>> | undefined;
  for (const [i, options] of tries.entries()) {
    try { response = await provider.route(from, to, options); break; }
    catch (error) { if (!(error instanceof UnsupportedProviderCapabilityError) || i === tries.length - 1) throw error; }
  }
  if (!isProviderResponse(response)) throw new Error('Routing provider returned an invalid response envelope.');
  const route = response.data;
  if (!Number.isFinite(route.distanceMetres) || route.distanceMetres < 0
    || !Number.isFinite(route.durationSeconds) || route.durationSeconds < 0
    || typeof route.provider !== 'string' || !route.provider.trim()
    || !Number.isFinite(Date.parse(route.calculatedAt))) {
    throw new Error('Routing provider returned invalid route metrics.');
  }
  return {
    from,
    to,
    ...(fromPlaceId ? { fromPlaceId } : {}),
    ...(toPlaceId ? { toPlaceId } : {}),
    distanceMetres: route.distanceMetres,
    durationSeconds: route.durationSeconds,
    provider: route.provider,
    calculatedAt: route.calculatedAt,
    ...(route.geometry ? { geometry: route.geometry } : {}),
    metadata: response.metadata,
  };
}

/** Calculates route estimates for a draft suggestion without writing route legs to the trip store. */
export async function verifySuggestionRoutes(
  trip: Trip,
  tripDays: TripDay[],
  suggestion: AiItinerarySuggestion,
  places: Place[],
  provider?: RoutingProvider,
): Promise<SuggestionRouteVerification> {
  if (!provider) {
    return {
      status: 'not_configured', days: [], totalDistanceMetres: 0, totalDrivingSeconds: 0,
      withinDailyMax: null,
      warnings: [tl('Route estimates are not configured; route feasibility has not been checked.')],
    };
  }

  const placeById = new Map(places.map(place => [place.id, place]));
  const savedDays = new Map(tripDays.map(day => [day.dayNumber, day]));
  const suggestedDays = [...suggestion.days].sort((a, b) => a.dayNumber - b.dayNumber);
  const lastDayNumber = Math.max(0, ...suggestedDays.map(day => day.dayNumber), ...savedDays.keys());
  const estimates: DayRouteEstimate[] = [];
  const warnings: string[] = [];
  let status: SuggestionRouteVerification['status'] = 'complete';
  let previousEndLocation = trip.startLocation;
  let totalDistanceMetres = 0;
  let totalDrivingSeconds = 0;
  let allDaysWithinDailyMax = true;

  for (const suggestedDay of suggestedDays) {
    const savedDay = savedDays.get(suggestedDay.dayNumber);
    const startLocation = savedDay?.startLocation ?? previousEndLocation ?? trip.startLocation;
    const segments: RouteSegmentEstimate[] = [];
    let currentLocation = startLocation;
    let currentPlaceId: string | undefined;
    const dayPlaces = suggestedDay.placeIds.map(id => placeById.get(id)).filter((place): place is Place => !!place);

    try {
      for (const place of dayPlaces) {
        const segment = await estimateSegment(trip, provider, currentLocation, place.location, currentPlaceId, place.id);
        if (segment) segments.push(segment);
        currentLocation = place.location;
        currentPlaceId = place.id;
      }
      const configuredEnd = savedDay?.endLocation
        ?? (suggestedDay.dayNumber === lastDayNumber ? trip.endLocation ?? trip.startLocation : undefined);
      if (configuredEnd) {
        const segment = await estimateSegment(trip, provider, currentLocation, configuredEnd, currentPlaceId);
        if (segment) segments.push(segment);
        currentLocation = configuredEnd;
      }

      const dayDistance = segments.reduce((sum, segment) => sum + segment.distanceMetres, 0);
      const dayDrivingSeconds = segments.reduce((sum, segment) => sum + segment.durationSeconds, 0);
      const withinDailyMax = dayDrivingSeconds <= trip.preferences.dailyDrivingMaxMinutes * 60;
      if (!withinDailyMax) {
        allDaysWithinDailyMax = false;
        warnings.push(tl('Estimated driving exceeds the configured daily maximum on day {dayNumber}.', { dayNumber: suggestedDay.dayNumber }));
      }
      estimates.push({
        dayNumber: suggestedDay.dayNumber,
        segments,
        totalDistanceMetres: dayDistance,
        totalDrivingSeconds: dayDrivingSeconds,
        withinDailyMax,
      });
      totalDistanceMetres += dayDistance;
      totalDrivingSeconds += dayDrivingSeconds;
      previousEndLocation = configuredEnd ?? currentLocation;
    } catch (error) {
      status = error instanceof UnsupportedProviderCapabilityError ? 'unsupported' : 'partial';
      warnings.push(error instanceof UnsupportedProviderCapabilityError
        ? tl('The configured routing provider cannot honour the trip road-surface preference.')
        : tl('Route estimates could not be completed for day {dayNumber}.', { dayNumber: suggestedDay.dayNumber }));
      const partialDistance = segments.reduce((sum, segment) => sum + segment.distanceMetres, 0);
      const partialDrivingSeconds = segments.reduce((sum, segment) => sum + segment.durationSeconds, 0);
      totalDistanceMetres += partialDistance;
      totalDrivingSeconds += partialDrivingSeconds;
      estimates.push({
        dayNumber: suggestedDay.dayNumber,
        segments,
        totalDistanceMetres: partialDistance,
        totalDrivingSeconds: partialDrivingSeconds,
        withinDailyMax: null,
      });
      break;
    }
  }

  return {
    status,
    days: estimates,
    totalDistanceMetres,
    totalDrivingSeconds,
    withinDailyMax: status === 'complete' ? allDaysWithinDailyMax : null,
    warnings,
  };
}
