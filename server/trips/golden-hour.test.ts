import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goldenHourWarnings, sunCrossing } from './golden-hour.ts';

const at = { latitude: -37.8136, longitude: 144.9631 };
const place = (id: string, category: string) => ({ id, name: id === 'p' ? 'Pier at dawn' : 'Café', category, location: { label: id, ...at }, source: { provider: 'test' } });
const stop = (stopId: string, arrivalTime: string, departureTime: string) => ({ stopId, name: stopId, order: 1, drivingMinutesFromPrevious: 0, arrivalTime, departureTime, visitDurationMinutes: 30 });
const run = (arrival: string, departure: string, date: string | null = '2026-12-21') => goldenHourWarnings(
  { startLocation: { label: 'Home', ...at }, preferences: {}, ...(date ? { startDate: date } : {}) } as never, [],
  { days: [{ dayNumber: 1, placeIds: ['p', 'c'] }], warnings: [] },
  [place('p', 'photography'), place('c', 'cafe')] as never,
  [{ dayNumber: 1, schedule: { stops: [stop('p', arrival, departure), stop('c', '12:00', '12:30')] } as never }],
);

test('the sun crossing matches Melbourne\'s almanac on the summer solstice', () => {
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Australia/Melbourne' });
  const [rise, set] = sunCrossing('2026-12-21', at.latitude, at.longitude, -0.833)!.map(d => clock.format(d));
  // Almanac: sunrise 05:54, sunset 20:42 (AEDT). Allow a couple of minutes.
  assert.ok(Math.abs(Number(rise.slice(3)) + 60 * Number(rise.slice(0, 2)) - 354) <= 2, rise);
  assert.ok(Math.abs(Number(set.slice(3)) + 60 * Number(set.slice(0, 2)) - 1242) <= 2, set);
  assert.equal(sunCrossing('2026-12-21', 78.2, 15.6, -0.833), null, 'midnight sun in Svalbard');
});

test('a photography stop at midday is flagged, one at dusk or dawn is not, and other stops are ignored', () => {
  const midday = run('12:00', '12:30');
  assert.equal(midday.length, 1);
  assert.match(midday[0], /^Pier at dawn on day 1 is visited at 12:00, outside the golden hours there \(05:\d\d–0\d:\d\d and \d\d:\d\d–20:\d\d\)\.$/);
  assert.deepEqual(run('20:10', '20:40'), []);
  assert.deepEqual(run('06:00', '06:20'), []);
});

test('no date, no warning', () => {
  assert.deepEqual(run('12:00', '12:30', null), []);
});
