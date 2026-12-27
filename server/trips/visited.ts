import type { Location, TripDayStop } from './model.ts';
import { metresApart } from './share-link.ts';
import { accessTo } from './sharing.ts';
import type { AppUser, TripStore } from './store.ts';

/** The latest visit to a place on another trip. */
export interface EarlierVisit { tripId: string; tripName: string; visitedAt: NonNullable<TripDayStop['visitedAt']> }
interface VisitablePlace { placeId?: string; name: string; location: Location }

const placeIds = (place: VisitablePlace) => [place.placeId, place.location.providerPlaceId].filter(Boolean);
const plainName = (name: string) => name.trim().toLocaleLowerCase();
const keys = (place: VisitablePlace) => [...new Set([...placeIds(place).map(id => 'id ' + id), 'name ' + plainName(place.name)])];
/** The same provider record, or the same name within 300 m: a place added by hand has no provider record. */
const samePlace = (a: VisitablePlace, b: VisitablePlace) => placeIds(a).some(id => placeIds(b).includes(id))
  || (plainName(a.name) === plainName(b.name) && metresApart(a.location, b.location) <= 300);

/**
 * Returns a lookup of places marked visited on trips other than this one. A signed-in person's lookup covers only
 * their own trips, trips shared with them and trips open to everyone: an admin's is not filled with other people's.
 */
export function visitedElsewhere(store: TripStore, tripId: string, user?: AppUser): (place: VisitablePlace) => EarlierVisit | undefined {
  const sharing = user && store.listTripSharing();
  const canSee = (id: string) => !user || (sharing!.has(id) && !!accessTo(sharing!.get(id)!, { ...user, role: 'member' }));
  const visits = store.listVisitedStops().filter(visit => visit.tripId !== tripId && canSee(visit.tripId));
  // Looked up by record and by name, latest visit first, rather than comparing every stop with every visit ever made.
  const by = new Map<string, number[]>();
  visits.forEach(({ stop }, i) => { for (const key of keys(stop)) by.set(key, [...by.get(key) ?? [], i]); });
  return place => {
    const visit = keys(place).flatMap(key => by.get(key) ?? []).sort((a, b) => a - b).map(i => visits[i]).find(({ stop }) => samePlace(stop, place));
    return visit && { tripId: visit.tripId, tripName: visit.tripName, visitedAt: visit.visitedAt };
  };
}
