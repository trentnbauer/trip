/** Canonical trip-planning domain types. External provider payloads must be mapped into these types. */
export type TripStatus = 'draft' | 'planned' | 'completed' | 'archived';
export type RoadSurfacePreference = 'any' | 'sealed_preferred' | 'sealed_only' | 'unsealed_preferred';
export type TripInterest = 'scenic' | 'coastal' | 'photography' | 'food' | 'history' | 'nature' | 'architecture' | 'wildlife';
export type StopCategory = 'attraction' | 'scenic_lookout' | 'beach' | 'photography' | 'cafe' | 'lunch' | 'dinner' | 'accommodation' | 'fuel' | 'rest';
export interface Coordinates { latitude: number; longitude: number }
export interface Location extends Coordinates {
  label: string;
  providerPlaceId?: string;
}
export interface TripPreferences {
  dailyDrivingTargetMinutes: number;
  dailyDrivingMaxMinutes: number;
  /** The longest drive without a stop; absent for no limit. */
  maxLegMinutes?: number;
  roadSurface: RoadSurfacePreference;
  interests: TripInterest[];
  exclusions: string[];
  requiredStops: string[];
  lunchWindow: { start: string; end: string };
  dinnerWindow: { start: string; end: string };
  /** IANA time zone the trip happens in, used to read camera clocks; absent when it follows the starting place (trip-zone.ts). */
  timeZone?: string;
}
export interface Trip {
  /** shortId names the trip in the app's addresses only (/trips/k7m2x9qd); everything else goes by id. */
  id: string; shortId: string; name: string; status: TripStatus; startDate?: string; endDate?: string;
  startLocation: Location; endLocation?: Location; preferences: TripPreferences;
  createdAt: string; updatedAt: string;
}
export interface TripDay {
  id: string; tripId: string; dayNumber: number; date?: string;
  /** When the day sets off, as HH:mm; absent to use the viewer's usual start. With an arriveTime it is worked out from that. */
  startTime?: string;
  /** When to reach the end of the day, as HH:mm: its last stop, or where the drive after that one goes. */
  arriveTime?: string;
  startLocation?: Location; endLocation?: Location; notes: string;
}
/** A reusable, provider-backed place record. AI-generated prose is not canonical place data. */
export interface Place {
  id: string; name: string; category: StopCategory; location: Location;
  description?: string; address?: string; website?: string; openingHours?: string[];
  /** Set on a town offered for a meal: how many places to eat it has. */
  eateries?: number;
  /** Named by the AI but not found on the map by name, so its position is only somewhere near its town. */
  approximate?: true;
  source: { provider: string; providerPlaceId?: string; verifiedAt?: string };
}
/** What a provider said about a stop's place when it was chosen, kept so the stop shows where each detail came from. */
export type StopDetails = Pick<Place, 'address' | 'website' | 'openingHours' | 'source'>;
export interface Stop {
  id: string; placeId?: string; name: string; category: StopCategory; location: Location;
  description?: string; durationMinutes: number; notes?: string; details?: StopDetails;
  /** The latest time to arrive on its day, as HH:mm. */
  mustArriveBy?: string;
  /** Private, like notes: never on a read-only link. */
  bookingReference?: string;
  origin: 'manual' | 'generated' | 'imported';
}
export interface TripDayStop {
  id: string; tripDayId: string; stopId: string; order: number;
  plannedArrival?: string; plannedDeparture?: string;
  visitedAt?: string;
  /** User edits are preserved when an AI-generated section is regenerated. */
  locked: boolean;
}
export interface RouteLeg {
  id: string; fromStopId: string; toStopId: string; distanceMetres: number;
  durationSeconds: number; provider: string; calculatedAt: string; geometry?: string; tollMetres?: number;
}
/** A route estimate attached to a day. Locations are snapshotted so deleting a stop does not erase the route record. */
export interface TripDayRouteLeg {
  id: string;
  tripDayId: string;
  order: number;
  fromStopId?: string;
  toStopId?: string;
  fromLocation: Location;
  toLocation: Location;
  distanceMetres: number;
  durationSeconds: number;
  provider: string;
  calculatedAt: string;
  geometry?: string;
  /** Metres of the leg on toll roads, when the router reports it. */
  tollMetres?: number;
}
export interface TripSnapshotDay {
  day: TripDay;
  stops: Array<{ association: TripDayStop; stop: Stop }>;
  routeLegs: TripDayRouteLeg[];
}

export interface TripSnapshot {
  trip: Trip;
  days: TripSnapshotDay[];
}

export interface TripRevisionSummary {
  id: string;
  tripId: string;
  revisionNumber: number;
  createdAt: string;
  reason?: string;
}

export interface TripRevision extends TripRevisionSummary {
  snapshot: TripSnapshot;
}

export interface TripChecklistItem {
  id: string;
  tripId: string;
  text: string;
  order: number;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TripExport {
  id: string; tripId: string; format: 'google_my_maps_csv' | 'kml';
  createdAt: string; selectedDayNumbers?: number[];
}
export const DEFAULT_TRIP_PREFERENCES: Readonly<TripPreferences> = Object.freeze({
  dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'sealed_preferred',
  interests: [], exclusions: [], requiredStops: [],
  lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' },
});
