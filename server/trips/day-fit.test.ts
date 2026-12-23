import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiStopCandidate } from '../providers/contracts.ts';
import { fitDays, type DayFitOptions } from './day-fit.ts';
import type { Place, Trip } from './model.ts';
import { straightLineMetres } from './route-refresh.ts';
import { verifySuggestionRoutes } from './route-verification.ts';
import { buildSuggestionSchedules, MEAL_MINUTES } from './suggestion-schedule.ts';
import { parseTripCreate } from './validation.ts';

const parsed = parseTripCreate({ name: 'Bendigo Day Trip', startLocation: { label: 'Ballarat', latitude: -37.5623, longitude: 143.8605 } });
if (!parsed.ok) throw new Error('Test trip input was invalid.');
const trip = { id: 't', status: 'draft', createdAt: '', updatedAt: '', ...parsed.value } as Trip;
const at = (id: string, category: Place['category'], latitude: number, longitude: number, area?: AiStopCandidate['area']): AiStopCandidate => ({
  placeId: id, place: { id, name: id, category, location: { label: id, latitude, longitude }, source: { provider: 'test' } }, ...(area ? { area } : {}),
});
// The draft Trent was given: 11 stops, four of them lunches at the end, and a waterfall in the opposite direction.
const all = [
  at('Observatory', 'photography', -37.58, 143.87, 'start'), at('Memorial', 'photography', -37.54, 143.85, 'start'), at('Lal Lal Falls', 'scenic_lookout', -37.68, 144.03, 'start'),
  at('Bendigo', 'attraction', -36.7588, 144.2826, 'destination'), at('Poppet Head', 'photography', -36.75, 144.24, 'destination'), at('Peppers', 'cafe', -36.76, 144.28, 'destination'),
  at('Mickey Mouse Hill', 'scenic_lookout', -36.85, 144.30, 'destination'), at('Axedale Store', 'lunch', -36.79, 144.50, 'destination'), at('Dhosa Hut', 'lunch', -36.76, 144.28, 'destination'),
  at('KFC', 'lunch', -36.77, 144.27, 'destination'), at('McDonalds', 'lunch', -36.78, 144.29, 'destination'),
  at('Castlemaine Gallery', 'photography', -37.06, 144.21, 'way 1'), at('Talbot Arch', 'photography', -37.17, 143.70, 'way 2'),
];
const given = all.slice(0, 11).map(candidate => candidate.placeId);
async function fit(placeIds: string[], more: Partial<DayFitOptions> = {}, metresPerSecond = 20, extra: AiStopCandidate[] = []) {
  const candidates = new Map([...all, ...extra].map(candidate => [candidate.placeId, candidate]));
  const places = () => [...candidates.values()].map(candidate => candidate.place);
  const visitMinutes = (place: Place) => place.id === 'Bendigo' ? 150 : MEAL_MINUTES[place.category] ?? (place.category === 'photography' ? 60 : 45);
  const result = await fitDays({ days: [{ dayNumber: 1, placeIds }], warnings: [] }, {
    trip, tripDays: [], candidates, requiredPlaceIds: ['Bendigo'], lockedStops: [], startTime: () => '09:00', visitMinutes, kinds: ['photography', 'scenic_lookout'], differentWayBackFrom: 'Bendigo', addMeals: true,
    routes: suggestion => verifySuggestionRoutes(trip, [], suggestion, places(), { route: async (a, b) => {
      const distanceMetres = straightLineMetres(a, b) * 1.3;
      return { data: { distanceMetres, durationSeconds: distanceMetres / metresPerSecond, provider: 'test', calculatedAt: '2026-12-20T00:00:00.000Z' }, metadata: { provider: 'test', retrievedAt: '2026-12-20T00:00:00.000Z' } };
    } }),
    ...more,
  });
  const schedules = buildSuggestionSchedules(() => '09:00', 45, trip, result.suggestion, places(), result.routes, new Map([['Bendigo', 150]]), 60);
  return { ...result, order: result.suggestion.days[0].placeIds, schedules, category: (id: string) => candidates.get(id)!.place.category, name: (id: string) => candidates.get(id)!.place.name };
}

test('a draft with too many stops and four lunches becomes a day that can be done', async () => {
  const { order, schedules, leftOut, routes, category, noOtherWay } = await fit(given);
  const schedule = schedules.days[0].schedule;
  assert.equal(schedules.status, 'complete');
  assert.ok(schedule.finishTime <= '20:00', schedule.finishTime);
  assert.equal(routes.withinDailyMax, true);
  assert.ok(order.includes('Bendigo'));
  assert.equal(order.filter(id => category(id) === 'lunch').length, 1);
  assert.ok(order.filter(id => category(id) === 'dinner').length <= 1);
  assert.deepEqual(schedule.warnings.filter(warning => warning.code === 'meal_window_missed'), []);
  assert.ok(leftOut.includes('Lal Lal Falls') && !order.includes('Peppers'), leftOut.join());
  const [out, there, back] = ['Castlemaine Gallery', 'Bendigo', 'Talbot Arch'].map(id => order.indexOf(id));
  assert.ok(out >= 0 && back >= 0 && (out - there) * (back - there) < 0, 'out one way, back the other: ' + order.join());
  assert.equal(noOtherWay, false);
});

test('meals stay at mealtimes when the roads are slower than guessed', async () => {
  const { schedules } = await fit(given, {}, 14);
  assert.equal(schedules.status, 'complete');
  assert.deepEqual(schedules.days[0].schedule.warnings.filter(warning => warning.code === 'meal_window_missed'), []);
});

test('saved stops keep their order and are never left out', async () => {
  const lockedStops = [{ placeId: 'Lal Lal Falls', dayNumber: 1, order: 1 }, { placeId: 'KFC', dayNumber: 1, order: 2 }];
  const { order, category } = await fit(['Lal Lal Falls', 'KFC', ...given.filter(id => id !== 'Lal Lal Falls' && id !== 'KFC')], { lockedStops, requiredPlaceIds: ['Bendigo', 'Lal Lal Falls', 'KFC'] });
  assert.ok(order.includes('Lal Lal Falls') && order.indexOf('Lal Lal Falls') < order.indexOf('KFC'));
  assert.equal(order.filter(id => category(id) === 'lunch').length, 1, 'the saved lunch is the lunch');
  const redo = await fit(['Lal Lal Falls', 'Observatory', 'Bendigo', 'KFC'], { lockedStops, redoDay: 1, requiredPlaceIds: ['Bendigo', 'Lal Lal Falls', 'KFC'], tripDays: [{ id: 'd', tripId: 't', dayNumber: 1, notes: '' }] });
  assert.ok(redo.order.indexOf('Lal Lal Falls') < redo.order.indexOf('KFC'));
  assert.ok(redo.order.includes('Bendigo'));
});

test('a sensible short day is left as the AI gave it', async () => {
  const { order, leftOut } = await fit(['Castlemaine Gallery', 'Bendigo', 'Talbot Arch']);
  assert.deepEqual([order, leftOut], [['Castlemaine Gallery', 'Bendigo', 'Talbot Arch'], []]);
});

test('a round trip with a night away goes out one way and comes back the other', async () => {
  const candidates = new Map(all.map(candidate => [candidate.placeId, candidate]));
  const places = all.map(candidate => candidate.place), away = candidates.get('Bendigo')!.place.location;
  const tripDays = [{ id: 'a', tripId: 't', dayNumber: 1, notes: '', endLocation: away }, { id: 'b', tripId: 't', dayNumber: 2, notes: '', startLocation: away }];
  const plan = async (first: string[], second: string[]) => (await fitDays({ days: [{ dayNumber: 1, placeIds: first }, { dayNumber: 2, placeIds: second }], warnings: [] }, {
    trip, tripDays, candidates, requiredPlaceIds: [], lockedStops: [], startTime: () => '09:00', visitMinutes: () => 45, kinds: [], turnAfterDay: 1, addMeals: false,
    routes: suggestion => verifySuggestionRoutes(trip, tripDays, suggestion, places, undefined),
  })).suggestion.days.map(day => day.placeIds);
  assert.deepEqual(await plan([], []), [['Castlemaine Gallery'], ['Talbot Arch']], 'one is added each way');
  assert.deepEqual(await plan(['Talbot Arch'], ['Castlemaine Gallery']), [['Castlemaine Gallery'], ['Talbot Arch']], 'picks on the wrong day change over');
});

test('stops asked for on the way back are added there, even when the AI adds none and the day is long already', async () => {
  const saved = ['Observatory', 'Lal Lal Falls', 'Bendigo'];
  const lockedStops = saved.map((placeId, i) => ({ placeId, dayNumber: 1, order: i + 1 }));
  const adding = { requiredPlaceIds: saved, lockedStops, kinds: ['scenic_lookout' as const], differentWayBackFrom: undefined, addMeals: false, newStops: { place: 'Bendigo', side: 'back' as const } };
  for (const answer of [saved, ['Talbot Arch', ...saved, 'KFC']]) {
    const { order, category } = await fit(answer, adding, 14);
    assert.deepEqual(order.slice(0, 3), saved, 'the trip is not rearranged');
    assert.ok(order.length > 3, order.join());
    assert.ok(order.every(id => category(id) !== 'lunch'), 'nobody asked for lunch');
  }
  const there = await fit(saved, { ...adding, newStops: { place: 'Bendigo', side: 'there' } });
  assert.equal(there.order.at(-1), 'Bendigo');
  assert.ok(there.order.length > 3);
});

test('lunch asked for is added when the AI forgets it', async () => {
  const lockedStops = [{ placeId: 'Bendigo', dayNumber: 1, order: 1 }];
  const { order, category } = await fit(['Bendigo'], { lockedStops, kinds: ['lunch'], differentWayBackFrom: undefined });
  assert.equal(order.filter(id => category(id) === 'lunch').length, 1);
});

test('lunch is planned in a town with a choice of places to eat, not at the restaurant the AI chose', async () => {
  const town = at('Castlemaine', 'lunch', -37.064, 144.217);
  town.place.eateries = 12;
  const { order, category, name } = await fit(['Bendigo', 'KFC'], { kinds: ['lunch'], differentWayBackFrom: undefined, startTime: () => '08:30' }, 20, [town]);
  assert.deepEqual(order.filter(id => category(id) === 'lunch').map(name), ['Lunch in Castlemaine']);
  const without = await fit(['Bendigo', 'KFC'], { kinds: ['lunch'], differentWayBackFrom: undefined });
  assert.equal(without.order.filter(id => without.category(id) === 'lunch').length, 1, 'a restaurant still does when no town is near');
});

test('stops go along the drive when the AI bunches them all in the town the trip goes to', async () => {
  const inTown = ['Bendigo', 'Poppet Head', 'Mickey Mouse Hill', 'Tower'];
  const tower = at('Tower', 'photography', -36.757, 144.279, 'destination');
  const along = (order: string[]) => order.filter(id => ['Castlemaine Gallery', 'Talbot Arch', 'Lal Lal Falls'].includes(id)).length;
  for (const more of [{}, { differentWayBackFrom: undefined }, { differentWayBackFrom: undefined, kinds: [] }]) {
    const some = await fit(inTown, { alongTheWayTo: { place: 'Bendigo', only: false }, ...more }, 20, [tower]);
    assert.ok(along(some.order) >= 2, some.order.join());
    assert.ok(some.order.length - along(some.order) <= 5, some.order.join());
  }
  const only = await fit(inTown, { alongTheWayTo: { place: 'Bendigo', only: true }, differentWayBackFrom: undefined }, 20, [tower]);
  assert.ok(along(only.order) >= 2 && !inTown.slice(1).some(id => only.order.includes(id)), only.order.join());
  const long = await fit(inTown, { alongTheWayTo: { place: 'Bendigo', only: false } }, 14, [tower]);
  assert.ok(along(long.order) >= 1, 'the stops in town go first when the day is too long: ' + long.order.join());
});

test('a drive longer than the most in one go gets a stop near its middle, unless the day is full', async () => {
  const limited = { ...trip, preferences: { ...trip.preferences, maxLegMinutes: 60 } };
  const plain = { trip: limited, kinds: [], differentWayBackFrom: undefined, addMeals: false };
  const middle = at('Halfway Lookout', 'scenic_lookout', -37.16, 144.07), aside = at('Far Lookout', 'scenic_lookout', -37.16, 145.2);
  const longest = (routes: Awaited<ReturnType<typeof fit>>['routes']) => Math.max(...routes.days[0].segments.map(leg => leg.durationSeconds / 60));
  const without = await fit(['Bendigo'], { ...plain, trip });
  assert.deepEqual(without.order, ['Bendigo']);
  assert.ok(longest(without.routes) > 60);
  const both = await fit(['Bendigo'], plain, 20, [middle, aside]);
  assert.equal(both.order.length, 3, both.order.join());
  assert.equal(both.order[1], 'Bendigo', 'one stop each way');
  assert.ok(!both.order.includes('Far Lookout') && !both.order.includes('Observatory'), both.order.join());
  assert.ok(longest(both.routes) < longest(without.routes));
  const back = await fit(['Bendigo'], { ...plain, newStops: { place: 'Bendigo', side: 'back' } }, 20, [middle]);
  assert.equal(back.order[0], 'Bendigo', 'only on the way back when that was asked for');
  assert.ok(back.order.length > 1);
  assert.deepEqual((await fit(['Bendigo'], { ...plain, kinds: ['accommodation'] }, 20, [middle])).order, ['Bendigo'], 'nothing that was not asked for');
  assert.deepEqual((await fit(['Bendigo'], { ...plain, visitMinutes: place => place.id === 'Bendigo' ? 150 : 600 }, 20, [middle])).order, ['Bendigo'], 'the day would be too long');
});
