import type { AiItineraryRequest, AiItinerarySuggestion, AiStopCandidate } from '../providers/contracts.ts';
import type { Location, Place, StopCategory, Trip, TripDay } from './model.ts';
import { tl } from '../../lib/i18n.ts';
import { straightLineMetres } from './route-refresh.ts';
import type { SuggestionRouteVerification } from './route-verification.ts';

export interface DayFitOptions {
  trip: Trip;
  tripDays: TripDay[];
  /** Places by id. A restaurant's category is set here to the meal it is planned for. */
  candidates: Map<string, AiStopCandidate>;
  requiredPlaceIds: string[];
  lockedStops: AiItineraryRequest['lockedStops'];
  /** Only this day is planned; the others stay as they are. */
  redoDay?: number;
  /** When each day starts, by day number, as HH:mm. */
  startTime: (dayNumber: number) => string;
  visitMinutes: (place: Place) => number;
  /** The kinds of stop asked for; others are the first to go. */
  kinds: StopCategory[];
  /** The place to go to, when the traveller asked to come back from it a different way. */
  differentWayBackFrom?: string;
  /** The same for a round trip of several days: the night after this day is spent there, and the way back starts the day after. */
  turnAfterDay?: number;
  /** New stops go only on the way to this place, or only on the way back from it. */
  newStops?: { place: string; side: 'there' | 'back' };
  /** The far place the trip goes to, when new stops belong along the drive rather than there; `only` when the request says so. */
  alongTheWayTo?: { place: string; only: boolean };
  /** False when stops are being added to a trip and nothing to eat was asked for. */
  addMeals: boolean;
  routes: (suggestion: AiItinerarySuggestion) => Promise<SuggestionRouteVerification>;
}
export interface DayFit { suggestion: AiItinerarySuggestion; routes: SuggestionRouteVerification; leftOut: string[]; noOtherWay: boolean }

const SIGHTS: StopCategory[] = ['attraction', 'scenic_lookout', 'beach', 'photography'];
/** Stops this close to the place the trip goes to are at it, not on the way. */
const AT_PLACE_METRES = 15_000;
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const isMeal = (place: Place) => place.category === 'lunch' || place.category === 'dinner';
/** A place to eat as one meal's stop; a town with a choice of places is named for the meal. */
export function asMeal(place: Place, meal: 'lunch' | 'dinner'): Place {
  const at = { town: place.location.label };
  return { ...place, category: meal, ...(place.eateries ? { name: meal === 'lunch' ? tl('Lunch in {town}', at) : tl('Dinner in {town}', at) } : {}) };
}
/** A rough drive in minutes, before the router is asked: roads a third longer than the straight line, at 70 km/h. */
const roughDrive = (a: Location, b: Location) => straightLineMetres(a, b) / 1000 * 1.3 / 70 * 60;
const pathDrive = (points: Location[]) => points.slice(1).reduce((sum, point, i) => sum + roughDrive(points[i], point), 0);

/**
 * Turns the AI's choice of stops into days a person could do. Models pick good places but are poor at order, clock and
 * distance, so those are settled here: stops go in a short driving order, a day has one lunch and one dinner at
 * mealtimes, and stops are left out until the driving is within the daily maximum and the day ends by the end of dinner time.
 * Drives longer than the trip's maximum in one go get a stop on the way where there is one.
 * Stops of the kinds asked for are added when the AI gives none. Required and saved stops are never left out, and saved
 * ones keep their order.
 */
export async function fitDays(suggestion: AiItinerarySuggestion, options: DayFitOptions): Promise<DayFit> {
  const { trip, candidates, lockedStops, redoDay } = options;
  const { dailyDrivingMaxMinutes, maxLegMinutes, lunchWindow, dinnerWindow } = trip.preferences;
  const startOf = (dayNumber: number) => minutesOf(options.startTime(dayNumber));
  // A day that starts late still gets some hours.
  const finishBy = (start: number) => Math.min(1439, Math.max(minutesOf(dinnerWindow.end), start + 360));
  const fixed = new Set([...options.requiredPlaceIds, ...lockedStops.map(stop => stop.placeId)]);
  const savedDays = new Map(options.tripDays.map(day => [day.dayNumber, day]));
  const lastDay = Math.max(...suggestion.days.map(day => day.dayNumber), ...savedDays.keys());
  const placeOf = (id: string) => candidates.get(id)!.place;
  const picks = new Map(suggestion.days.map(day => [day.dayNumber, day.placeIds.map(placeOf)]));
  const mealPicks = new Map([...picks].map(([day, places]) => [day, options.addMeals ? places.filter(place => isMeal(place) && !fixed.has(place.id)) : []]));
  const optional = (place: Place) => !fixed.has(place.id) && !isMeal(place) && place.category !== 'accommodation';
  const asked = (place: Place) => options.kinds.includes(place.category) || (SIGHTS.includes(place.category) && options.kinds.some(kind => SIGHTS.includes(kind)));
  // Only what was asked for: a café is not a lookout, and lunch is not a reason to add sights to a trip that has stops.
  if (options.kinds.length) for (const [day, places] of picks) {
    picks.set(day, places.filter(place => !optional(place) || asked(place) || (!lockedStops.length && SIGHTS.includes(place.category))));
  }
  const turningDay = options.newStops && [...picks].find(([, places]) => places.some(place => place.id === options.newStops!.place))?.[0];
  if (turningDay !== undefined && redoDay === undefined) for (const [day, places] of picks) {
    if (options.newStops!.side === 'back' ? day >= turningDay : day <= turningDay) continue;
    picks.get(turningDay)!.push(...places.filter(optional));
    picks.set(day, places.filter(place => !optional(place)));
  }
  // Models bunch their picks in the town the trip goes to. When stops belong along the drive, only a couple stay there.
  const far = options.alongTheWayTo && picks.size && candidates.get(options.alongTheWayTo.place)?.place.location;
  const atPlace = (place: Place) => !!far && optional(place) && straightLineMetres(far, place.location) < AT_PLACE_METRES;
  const alongTheWay = (place: Place) => optional(place) && !atPlace(place) && (!far || straightLineMetres(trip.startLocation, place.location) > 5000);
  // With nothing particular asked for, a trip with no stops yet gets things to see.
  const wantedKind = (place: Place) => options.kinds.length ? asked(place) : !lockedStops.length && SIGHTS.includes(place.category);
  if (far && [...candidates.values()].some(({ place }) => alongTheWay(place) && wantedKind(place))) {
    let room = options.alongTheWayTo!.only ? 0 : 2 * picks.size;
    for (const [day, places] of picks) picks.set(day, places.filter(place => !atPlace(place) || room-- > 0));
  }
  const { turnAfterDay } = options;
  /** On a round trip of several days, whether a new stop found along one way would be on a day that takes the other. */
  const wrongWay = (day: number, place: Place) => {
    const area = candidates.get(place.id)!.area;
    return turnAfterDay !== undefined && optional(place) && (day > turnAfterDay ? area === 'way 1' : area === 'way 2');
  };
  if (turnAfterDay !== undefined) for (const [day, places] of [...picks]) {
    const moved = places.filter(place => wrongWay(day, place));
    const to = picks.get(day > turnAfterDay ? turnAfterDay : turnAfterDay + 1);
    if (!to || !moved.length) continue;
    picks.set(day, places.filter(place => !moved.includes(place)));
    to.push(...moved);
  }
  const used = new Set([...picks.values()].flat().map(place => place.id));
  const leftOut: string[] = [];
  let noOtherWay = false;

  // One stop each way is what makes the roads out and back differ.
  if ((options.differentWayBackFrom && lastDay === 1 || turnAfterDay !== undefined) && !options.newStops) {
    for (const area of ['way 1', 'way 2'] as const) {
      const to = picks.get(turnAfterDay === undefined ? 1 : area === 'way 1' ? turnAfterDay : turnAfterDay + 1);
      if (!to || [...picks.values()].flat().some(place => candidates.get(place.id)!.area === area && !isMeal(place))) continue;
      const along = [...candidates.values()].filter(candidate => candidate.area === area && SIGHTS.includes(candidate.place.category));
      const extra = along.find(({ place }) => options.kinds.includes(place.category)) ?? along[0];
      if (extra) { to.push(extra.place); used.add(extra.placeId); } else noOtherWay = true;
    }
  }

  /** How much slower the roads are than the rough guess; learnt from the router's answer. */
  let pace = 1;
  /** How many stops the AI should have given and didn't: three when it gave none, and at least two along the way to somewhere far. */
  const stopsMissing = () => {
    if (!(options.kinds.some(kind => !['lunch', 'dinner', 'accommodation'].includes(kind)) || (far && !options.kinds.length && !lockedStops.length))) return 0;
    const given = [...picks.values()].flat().filter(optional);
    return !given.length ? 3 : far ? Math.max(0, 2 - given.filter(alongTheWay).length) : 0;
  };
  let filling = stopsMissing();
  let refilled = filling > 0;
  const arrange = (): AiItinerarySuggestion => {
    let from = trip.startLocation;
    const mealsTaken = new Set<string>();
    return { ...suggestion, days: [...suggestion.days].sort((a, b) => a.dayNumber - b.dayNumber).map(day => {
      const saved = savedDays.get(day.dayNumber);
      const begin = saved?.startLocation ?? from;
      const end = saved?.endLocation ?? (day.dayNumber === lastDay ? trip.endLocation ?? trip.startLocation : undefined);
      const order = redoDay !== undefined && day.dayNumber !== redoDay ? day.placeIds.map(placeOf) : arrangeDay(day.dayNumber, begin, end, mealsTaken);
      from = end ?? order.at(-1)?.location ?? begin;
      return { ...day, placeIds: order.map(place => place.id) };
    }) };
  };
  const arrangeDay = (dayNumber: number, begin: Location, end: Location | undefined, mealsTaken: Set<string>): Place[] => {
    const start = startOf(dayNumber);
    const drive = (places: Place[]) => pathDrive([begin, ...places.map(place => place.location), ...(end ? [end] : [])]);
    const locked = lockedStops.filter(stop => stop.dayNumber === dayNumber).sort((a, b) => a.order - b.order).map(stop => placeOf(stop.placeId));
    const free = picks.get(dayNumber)!.filter(place => !locked.includes(place) && (fixed.has(place.id) || !isMeal(place)));
    const night = free.find(place => place.category === 'accommodation');
    const stops = free.filter(place => place.category !== 'accommodation' || (fixed.has(place.id) && place !== night));
    let order = [...locked];
    const insertAt = (places: Place[], place: Place, i: number) => [...places.slice(0, i), place, ...places.slice(i)];
    for (const place of [...stops].sort((a, b) => Number(fixed.has(b.id)) - Number(fixed.has(a.id)))) {
      const all = Array.from({ length: order.length + 1 }, (_, i) => insertAt(order, place, i));
      const slots = all.some(allowed) ? all.filter(allowed) : all;
      order = slots.reduce((best, slot) => drive(withNight(slot)) < drive(withNight(best)) - 0.01 ? slot : best);
    }
    // Turning a stretch around undoes the crossings that adding one stop at a time leaves behind.
    for (let shorter = true; shorter;) {
      shorter = false;
      for (let i = 0; i < order.length - 1; i++) for (let j = i + 2; j <= order.length; j++) {
        const turned = [...order.slice(0, i), ...order.slice(i, j).reverse(), ...order.slice(j)];
        if (allowed(turned) && drive(withNight(turned)) < drive(withNight(order)) - 0.01) { order = turned; shorter = true; }
      }
    }
    /** Saved stops in their own order, new ones on the part of the drive asked for, and one way there, the other way back when that was asked for. */
    function allowed(places: Place[]): boolean {
      const there = places.findIndex(place => place.id === options.differentWayBackFrom);
      const kept = places.filter(place => locked.includes(place));
      if (places.some(place => wrongWay(dayNumber, place))) return false;
      if (options.newStops) {
        const turn = places.findIndex(place => place.id === options.newStops!.place);
        if (turn >= 0 && places.some((place, i) => optional(place) && (options.newStops!.side === 'back' ? i < turn : i > turn))) return false;
        return kept.every((place, i) => place === locked[i]);
      }
      return kept.every((place, i) => place === locked[i])
        && (there < 0 || places.every((place, i) => { const area = candidates.get(place.id)!.area; return area === 'way 1' ? i < there : area !== 'way 2' || i > there; }));
    }
    function withNight(places: Place[]) { return night ? [...places, night] : places; }
    // The AI left out stops asked for, so the ones least out of the way are used: all on one day, or one on each.
    if (filling > 0 && (redoDay !== undefined || turningDay === undefined || dayNumber === turningDay)) {
      const wanted = [...candidates.values()].map(candidate => candidate.place).filter(place => alongTheWay(place) && wantedKind(place) && !used.has(place.id));
      for (let room = turningDay !== undefined || redoDay !== undefined || picks.size === 1 ? filling : 1; room > 0; room--) {
        let best: { cost: number; order: Place[]; place: Place } | undefined;
        for (const place of wanted) {
          // Not two in the same town.
          if (order.some(other => optional(other) && straightLineMetres(other.location, place.location) < 5000)) continue;
          for (let i = 0; i <= order.length; i++) {
            const next = insertAt(order, place, i);
            if (!allowed(next)) continue;
            // The very kind asked for goes before other sights, and places the AI knows before ones that are only on the map.
            const cost = drive(withNight(next)) + (options.kinds.includes(place.category) ? 0 : 10) - (candidates.get(place.id)!.yourIdea ? 20 : 0);
            if (!best || cost < best.cost) best = { cost, order: next, place };
          }
        }
        if (!best) break;
        order = best.order;
        used.add(best.place.id);
      }
      picks.set(dayNumber, [...order, ...picks.get(dayNumber)!.filter(place => !order.includes(place))]);
    }
    // The AI may have had a reason for its order, so it stands when it is not much longer.
    const asGiven = picks.get(dayNumber)!.filter(place => order.includes(place));
    if (allowed(asGiven) && drive(withNight(asGiven)) <= Math.max(drive(withNight(order)) * 1.1, drive(withNight(order)) + 5)) order = asGiven;

    for (const [meal, window] of [['lunch', lunchWindow], ['dinner', dinnerWindow]] as const) {
      if (!(mealPicks.get(dayNumber)?.length || options.kinds.includes(meal)) || order.some(place => place.category === meal)) continue;
      const opens = minutesOf(window.start), closes = minutesOf(window.end);
      const visits = withNight(order).reduce((sum, place) => sum + options.visitMinutes(place), 0);
      if (start >= closes || start + drive(withNight(order)) * pace + visits <= opens) continue;
      // A town with a choice of places to eat comes before any one restaurant, even one the AI chose.
      const chosen = mealPicks.get(dayNumber) ?? [];
      const others = [...candidates.values()].map(candidate => candidate.place).filter(place => isMeal(place) && !used.has(place.id));
      const town = (item: Place) => !!item.eateries, restaurant = (item: Place) => !item.eateries;
      const place = placeMeal(chosen.filter(town)) ?? placeMeal(others.filter(town)) ?? placeMeal(chosen.filter(restaurant)) ?? placeMeal(others.filter(restaurant));
      if (!place) continue;
      mealsTaken.add(place.id);
      const planned = asMeal(place, meal);
      candidates.set(place.id, { ...candidates.get(place.id)!, place: planned });
      order = order.map(item => item.id === place.id ? planned : item);

      /** Puts the restaurant that costs the least extra driving where the day reaches it at mealtime. */
      function placeMeal(pool: Place[]): Place | undefined {
        let best: { cost: number; order: Place[]; place: Place } | undefined;
        for (const place of pool) {
          if (mealsTaken.has(place.id)) continue;
          for (let i = 0; i <= order.length; i++) {
            const before = order.slice(0, i);
            const arrival = start + pathDrive([begin, ...before.map(item => item.location), place.location]) * pace + before.reduce((sum, item) => sum + options.visitMinutes(item), 0);
            // A little inside the window, since the guess is rough.
            if (arrival < opens + 5 || arrival > closes - 5) continue;
            const next = insertAt(order, place, i), cost = drive(withNight(next));
            // Nobody drives far just to eat; without a meal the draft says one is missing.
            if ((cost - drive(withNight(order))) * pace > 25) continue;
            if (!best || cost < best.cost) best = { cost, order: next, place };
          }
        }
        if (best) order = best.order;
        return best?.place;
      }
    }
    return withNight(order);
  };

  /** Whether a day has too much in it. One that is long already with the stops that must stay may still get an hour more driving and two hours in all. */
  const tooLong = (start: number, begin: Location, order: Place[], end: Location, driving: number, minutes: number) => {
    const must = order.filter(place => fixed.has(place.id));
    const mustDrive = pathDrive([begin, ...must.map(place => place.location), end]) * pace;
    const mustTake = mustDrive + must.reduce((sum, place) => sum + options.visitMinutes(place), 0);
    return driving > Math.max(dailyDrivingMaxMinutes, mustDrive + 60) || start + minutes > Math.min(1439, Math.max(finishBy(start), start + mustTake + 120));
  };
  /** How a routed plan works out against the clock: the days with too much in them, and whether a new meal misses its window. */
  const check = (planned: AiItinerarySuggestion, routes: SuggestionRouteVerification) => {
    let guess = 0, real = 0, mealMissed = false;
    const long: Array<{ day: number; order: Place[]; begin: Location; end: Location; minutes: number }> = [];
    for (const day of routes.days) {
      if (redoDay !== undefined && day.dayNumber !== redoDay) continue;
      const start = startOf(day.dayNumber);
      const order = planned.days.find(item => item.dayNumber === day.dayNumber)!.placeIds.map(placeOf);
      guess += day.segments.reduce((sum, leg) => sum + roughDrive(leg.from, leg.to), 0);
      real += day.totalDrivingSeconds / 60;
      const minutes = day.totalDrivingSeconds / 60 + order.reduce((sum, place) => sum + options.visitMinutes(place), 0);
      if (day.segments.length && tooLong(start, day.segments[0].from, order, day.segments.at(-1)!.to, day.totalDrivingSeconds / 60, minutes)) {
        long.push({ day: day.dayNumber, order, minutes: start + minutes, begin: day.segments[0].from, end: day.segments.at(-1)!.to });
      }
      let clock = start;
      for (const place of order) {
        clock += day.segments.filter(leg => leg.toPlaceId === place.id).reduce((sum, leg) => sum + leg.durationSeconds / 60, 0);
        const window = place.category === 'lunch' ? lunchWindow : place.category === 'dinner' ? dinnerWindow : undefined;
        if (window && !fixed.has(place.id) && (clock < minutesOf(window.start) || clock > minutesOf(window.end))) mealMissed = true;
        clock += options.visitMinutes(place);
      }
    }
    return { long, mealMissed, pace: guess > 1 ? real / guess : pace };
  };
  let retimed = false;
  for (;;) {
    const planned = arrange();
    filling = 0;
    const routes = await options.routes(planned);
    const done = { suggestion: planned, routes, leftOut, noOtherWay };
    if (routes.status !== 'complete') return done;
    const checked = check(planned, routes), long = checked.long[0];
    pace = checked.pace;
    const drop = long && leastUseful(long);
    if (drop) {
      picks.set(long.day, picks.get(long.day)!.filter(place => place.id !== drop.id));
      leftOut.push(drop.name);
      // The AI's own picks were all too far; nearer ones get one try.
      if (!refilled && ![...picks.values()].flat().some(far ? alongTheWay : optional)) { filling = stopsMissing(); refilled = true; }
    } else if (checked.mealMissed && !retimed) retimed = true;
    else return breakUp(done);
  }

  /** Puts stops into drives longer than the maximum in one go, one at a time, where the day still works out with them. */
  async function breakUp(done: DayFit): Promise<DayFit> {
    if (!maxLegMinutes) return done;
    const isBreak = (place: Place) => options.kinds.length ? asked(place) : SIGHTS.includes(place.category) || place.category === 'cafe' || place.category === 'rest';
    const tried = new Set<string>();
    // shortcut: at most 10 tries, each routing the plan again; raise it if long trips keep drives that have places along them.
    for (let tries = 0; tries < 10; tries++) {
      let best: { cost: number; plan: AiItinerarySuggestion; place: Place; day: number } | undefined;
      const ids = done.suggestion.days.flatMap(day => day.placeIds);
      for (const day of done.routes.days) {
        if (redoDay !== undefined && day.dayNumber !== redoDay) continue;
        const planned = done.suggestion.days.find(item => item.dayNumber === day.dayNumber)!.placeIds;
        const daysBefore = done.suggestion.days.filter(item => item.dayNumber < day.dayNumber).reduce((sum, item) => sum + item.placeIds.length, 0);
        for (const leg of day.segments) {
          const at = leg.toPlaceId ? planned.indexOf(leg.toPlaceId) : planned.length;
          const whole = leg.durationSeconds / 60, direct = roughDrive(leg.from, leg.to);
          if (whole <= maxLegMinutes || direct < 1) continue;
          for (const { placeId, place, yourIdea, area } of candidates.values()) {
            if (used.has(placeId) || tried.has(placeId) || !optional(place) || !isBreak(place)) continue;
            const before = roughDrive(leg.from, place.location) * whole / direct, after = roughDrive(place.location, leg.to) * whole / direct;
            const longest = Math.max(before, after);
            // A stop near either end leaves the drive about as long as it was, and nobody goes far out of the way for a break.
            if (longest > whole * 0.75 || before + after - whole > 25) continue;
            const cost = Math.max(longest, maxLegMinutes) + before + after - whole - (yourIdea ? 20 : 0);
            if (best && cost >= best.cost) continue;
            if (wrongWay(day.dayNumber, place)) continue;
            const goingBack = (turn: string) => daysBefore + at > ids.indexOf(turn);
            if (options.newStops && goingBack(options.newStops.place) !== (options.newStops.side === 'back')) continue;
            if (options.differentWayBackFrom && area?.startsWith('way') && goingBack(options.differentWayBackFrom) !== (area === 'way 2')) continue;
            best = { cost, place, day: day.dayNumber, plan: { ...done.suggestion, days: done.suggestion.days.map(item => item.dayNumber !== day.dayNumber ? item
              : { ...item, placeIds: [...planned.slice(0, at), placeId, ...planned.slice(at)] }) } };
          }
        }
      }
      if (!best) break;
      tried.add(best.place.id);
      const { plan, day } = best, routes = await options.routes(plan);
      if (routes.status !== 'complete') break;
      const now = check(plan, routes);
      if (now.long.some(item => item.day === day) || (now.mealMissed && !check(done.suggestion, done.routes).mealMissed)) continue;
      used.add(best.place.id);
      done = { ...done, suggestion: plan, routes };
    }
    return done;
  }

  /** The stop to leave out: one of a kind nobody asked for, else the one that takes the most time. */
  function leastUseful({ order, begin, end, minutes }: { order: Place[]; begin: Location; end?: Location; minutes: number }): Place | undefined {
    const drive = (places: Place[]) => pathDrive([begin, ...places.map(place => place.location), ...(end ? [end] : [])]);
    const area = (place: Place) => candidates.get(place.id)!.area;
    const score = (place: Place) => (drive(order) - drive(order.filter(item => item !== place))) * pace + options.visitMinutes(place)
      + (options.kinds.length && !options.kinds.includes(place.category) ? 1000 : 0)
      // They cost little driving, but stops along the way are what was asked for.
      + (atPlace(place) ? 2000 : 0);
    // Coming back a different way was asked for, so its last stop each way stays, even over the driving maximum, while the day can still end by midnight.
    const keepsWay = (place: Place) => options.differentWayBackFrom && area(place)?.startsWith('way') && !order.some(item => item !== place && !isMeal(item) && area(item) === area(place));
    const choices = order.filter(optional).sort((a, b) => score(b) - score(a));
    return choices.find(place => !keepsWay(place)) ?? (minutes >= 1440 ? choices[0] : undefined);
  }
}
