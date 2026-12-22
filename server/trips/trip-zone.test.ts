import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES } from './model.ts';
import { automaticTimeZone, tripTimeZone } from './trip-zone.ts';

const at = (latitude: number, longitude: number) => ({ startLocation: { label: 'Start', latitude, longitude } });

test('a trip is in the zone chosen by hand, else its starting place\'s, else the container\'s', t => {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  process.env.TZ = 'Asia/Tokyo';
  assert.equal(automaticTimeZone(at(-38.33, 144.32)), 'Australia/Melbourne');
  assert.equal(automaticTimeZone(at(-30, 160)), 'Asia/Tokyo', 'open sea');
  assert.equal(tripTimeZone({ ...at(-38.33, 144.32), preferences: { ...DEFAULT_TRIP_PREFERENCES, timeZone: 'Europe/London' } }), 'Europe/London');
  process.env.TZ = 'Not/AZone';
  assert.equal(automaticTimeZone(at(-30, 160)), 'UTC');
});
